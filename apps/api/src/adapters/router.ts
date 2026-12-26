import {
  API_CONTRACT_VERSION,
  MIN_SUPPORTED_CONTRACT_VERSION,
  contract,
} from "@sahlkit/contract";
import { ORPCError, implement } from "@orpc/server";
import type { SessionUser } from "./auth";
import {
  pullChangesEffect,
  pushOpsEffect,
  runService,
} from "../services/effect-sync";
import {
  createSlot,
  listSlots,
  registerPushToken,
  unregisterPushToken,
} from "../services/sync-service";
import { invoiceDashboardEffect } from "../services/effect-invoices";
import { sendPushEffect } from "../services/push-service";
import type { ServerDb } from "../domain/ports";

export interface RpcContext {
  db: ServerDb;
  user: SessionUser | null;
  authEnabled: boolean;
  expoAccessToken?: string | undefined;
}

const os = implement(contract).$context<RpcContext>();

/** RBAC + auth enforced in the API itself, never by hiding UI. */
const requireUser = os.middleware(async ({ context, next }) => {
  if (!context.user) {
    throw new ORPCError("UNAUTHORIZED", { message: "Sign in required" });
  }
  return next({ context: { ...context, user: context.user } });
});

const requireAdmin = os.middleware(async ({ context, next }) => {
  if (!context.user) {
    throw new ORPCError("UNAUTHORIZED", { message: "Sign in required" });
  }
  if (context.user.role !== "admin") {
    throw new ORPCError("FORBIDDEN", { message: "Admin role required" });
  }
  return next({ context: { ...context, user: context.user } });
});

export const router = os.router({
  health: os.health.handler(async ({ context }) => ({
    ok: true,
    authEnabled: context.authEnabled,
    contractVersion: API_CONTRACT_VERSION,
    minContractVersion: MIN_SUPPORTED_CONTRACT_VERSION,
  })),
  slots: {
    list: os.slots.list.handler(async ({ context }) => ({
      slots: await listSlots(context.db),
    })),
    create: os.slots.create
      .use(requireAdmin)
      .handler(async ({ context, input }) => ({
        slot: await createSlot(context.db, {
          id: `slot_${crypto.randomUUID()}`,
          title: input.title,
          startsAt: input.startsAt,
          capacity: input.capacity,
        }),
      })),
  },
  sync: {
    push: os.sync.push
      .use(requireUser)
      .handler(async ({ context, input }) => ({
        results: await runService(
          pushOpsEffect(context.db, context.user.id, input.ops),
        ),
      })),
    pull: os.sync.pull
      .use(requireUser)
      .handler(async ({ context, input }) =>
        runService(
          pullChangesEffect(context.db, context.user.id, input.sinceSeq),
        ),
      ),
  },
  invoices: {
    dashboard: os.invoices.dashboard
      .use(requireUser)
      .handler(async ({ context, input }) =>
        runService(
          invoiceDashboardEffect(context.db, context.user.id, {
            ...(input?.timeZone ? { timeZone: input.timeZone } : {}),
          }),
        ),
      ),
  },
  devices: {
    registerPushToken: os.devices.registerPushToken
      .use(requireUser)
      .handler(async ({ context, input }) => {
        await registerPushToken(
          context.db,
          context.user.id,
          input.token,
          input.platform,
        );
        return { ok: true };
      }),
    unregisterPushToken: os.devices.unregisterPushToken
      .use(requireUser)
      .handler(async ({ context, input }) => {
        await unregisterPushToken(context.db, context.user.id, input.token);
        return { ok: true };
      }),
    sendTestPush: os.devices.sendTestPush
      .use(requireUser)
      .handler(async ({ context }) => {
        const report = await runService(
          sendPushEffect(
            context.db,
            context.user.id,
            {
              title: "SahlKit",
              body: "إشعار تجريبي — Test push from your SahlKit API",
            },
            { accessToken: context.expoAccessToken },
          ),
        );
        return { ok: true, sent: report.sent, pruned: report.pruned };
      }),
  },
});
