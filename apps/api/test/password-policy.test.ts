import { describe, expect, it } from "vitest";
import { passwordStrength, validatePassword } from "../src/domain/password-policy";

describe("password policy", () => {
  it("rejects password equal to email", () => {
    expect(validatePassword("user@example.com", { email: "user@example.com" })).toContain("equals_email");
  });
  it("rejects short/common/name and accepts strong", () => {
    expect(validatePassword("Short1!")).toContain("too_short");
    expect(validatePassword("password123")).toContain("common");
    expect(validatePassword("correct-horse-battery-42!", { email: "a@b.com" })).toEqual([]);
    expect(passwordStrength("correct-horse-battery-42!")).toBeGreaterThanOrEqual(3);
  });
});
