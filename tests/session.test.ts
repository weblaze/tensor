import { afterEach, describe, expect, it } from "vitest";
import { generatePassphrase, hashPassphrase, needsRehash, verifyPassphrase } from "@/lib/session";

const PEPPER = "test-pepper-0123456789";

afterEach(() => {
  delete process.env.PASSPHRASE_PEPPER;
});

describe("passphrase hashing", () => {
  it("hashes with the pepper when the server has one", async () => {
    process.env.PASSPHRASE_PEPPER = PEPPER;
    const h = await hashPassphrase("cedar-monsoon-quartz-banyan-42");
    expect(h.startsWith("pbkdf2p$20000$")).toBe(true);
    expect(await verifyPassphrase("cedar-monsoon-quartz-banyan-42", h)).toBe(true);
    expect(await verifyPassphrase("cedar-monsoon-quartz-banyan-43", h)).toBe(false);
    expect(needsRehash(h)).toBe(false);
  });

  it("a peppered hash is useless without the pepper", async () => {
    process.env.PASSPHRASE_PEPPER = PEPPER;
    const h = await hashPassphrase("cedar-monsoon-quartz-banyan-42");
    process.env.PASSPHRASE_PEPPER = "another-pepper";
    expect(await verifyPassphrase("cedar-monsoon-quartz-banyan-42", h)).toBe(false);
    delete process.env.PASSPHRASE_PEPPER;
    expect(await verifyPassphrase("cedar-monsoon-quartz-banyan-42", h)).toBe(false);
  });

  it("older hashes still sign in and are flagged for upgrade", async () => {
    const old = await hashPassphrase("amber-anchor-basil-cedar-10");
    expect(old.startsWith("pbkdf2$")).toBe(true);
    process.env.PASSPHRASE_PEPPER = PEPPER;
    expect(await verifyPassphrase("amber-anchor-basil-cedar-10", old)).toBe(true);
    expect(needsRehash(old)).toBe(true);
  });

  it("rejects malformed hashes", async () => {
    expect(await verifyPassphrase("x", "pbkdf2$1$c2FsdA==$aGFzaA==")).toBe(false);
    expect(await verifyPassphrase("x", "md5$x$y$z")).toBe(false);
    expect(await verifyPassphrase("x", null)).toBe(false);
  });

  it("generated passphrases are four words and a number", () => {
    const p = generatePassphrase();
    expect(p).toMatch(/^[a-z]+-[a-z]+-[a-z]+-[a-z]+-\d{2}$/);
  });
});
