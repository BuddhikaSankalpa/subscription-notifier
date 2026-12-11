import { test } from "node:test";
import assert from "node:assert/strict";
import { newPassword, passwordChange } from "../lib/password";
import { validatePassword } from "../lib/auth";

test("shared password limits preserve exact values and the existing maximum", () => {
  for (const value of ["", "abcd", "x".repeat(257)]) {
    assert.equal(newPassword.safeParse(value).success, false);
    assert.throws(() => validatePassword(value));
  }
  for (const value of ["abcde", "12345", " a b ", "     ", "x".repeat(256)]) {
    assert.equal(newPassword.parse(value), value);
    assert.doesNotThrow(() => validatePassword(value));
  }
  assert.equal(passwordChange.safeParse({ password: "abcde", confirm: "abcdf" }).success, false);
  assert.deepEqual(passwordChange.parse({ password: "abcde", confirm: "abcde" }), { password: "abcde", confirm: "abcde" });
});
