import { describe, it, expect } from "vitest";
import {
  normalizeContactsLimit,
  contactDisplayName,
  contactMatchesSearch,
} from "../src/commands/contacts.js";

describe("normalizeContactsLimit", () => {
  it("defaults invalid to 30", () => {
    expect(normalizeContactsLimit(undefined)).toBe(30);
    expect(normalizeContactsLimit("")).toBe(30);
    expect(normalizeContactsLimit("x")).toBe(30);
    expect(normalizeContactsLimit(0)).toBe(30);
  });
  it("caps at 200", () => {
    expect(normalizeContactsLimit(500)).toBe(200);
    expect(normalizeContactsLimit("999")).toBe(200);
  });
  it("accepts valid values", () => {
    expect(normalizeContactsLimit(1)).toBe(1);
    expect(normalizeContactsLimit("30")).toBe(30);
  });
});

describe("contactDisplayName", () => {
  it("prefers pushname then name then number", () => {
    expect(
      contactDisplayName({
        pushname: "A",
        name: "B",
        number: "1",
        id: { _serialized: "x@c.us" },
      }),
    ).toBe("A");
    expect(
      contactDisplayName({
        name: "B",
        number: "1",
        id: { _serialized: "x@c.us" },
      }),
    ).toBe("B");
  });
});

describe("contactMatchesSearch", () => {
  const c = {
    pushname: "Alice Smith",
    name: "A Smith",
    number: "15551234567",
    shortName: "",
  };

  it("matches empty query as show-all", () => {
    expect(contactMatchesSearch(c, "")).toBe(true);
    expect(contactMatchesSearch(c, "   ")).toBe(true);
  });
  it("is case-insensitive on name and number", () => {
    expect(contactMatchesSearch(c, "alice")).toBe(true);
    expect(contactMatchesSearch(c, "SMITH")).toBe(true);
    expect(contactMatchesSearch(c, "555")).toBe(true);
    expect(contactMatchesSearch(c, "999")).toBe(false);
  });
});
