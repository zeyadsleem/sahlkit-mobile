import { ErrorView } from "@/components/error-view";
import { t } from "@/lib/i18n";

export default function NotFound() {
  return <ErrorView title={t("notFoundTitle")} body={t("notFoundBody")} />;
}
