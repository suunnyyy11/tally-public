import { describe, expect, it } from "vitest";
import { hashToken, isUpiDebitSms, smsMessageId, upiRef } from "../../src/lib/ingest/sms";
import { SMS_FIXTURES } from "../fixtures/sms";

describe("isUpiDebitSms", () => {
  for (const f of SMS_FIXTURES) {
    it(`${f.upiDebit ? "accepts" : "rejects"}: ${f.name}`, () => {
      expect(isUpiDebitSms(f.text)).toBe(f.upiDebit);
    });
  }
  it("has 6 positives and 6 negatives", () => {
    expect(SMS_FIXTURES.filter((f) => f.upiDebit)).toHaveLength(6);
    expect(SMS_FIXTURES.filter((f) => !f.upiDebit)).toHaveLength(6);
  });
  it("needs both UPI and a debit word", () => {
    expect(isUpiDebitSms("Rs 500 debited from your card at AMAZON")).toBe(false);
    expect(isUpiDebitSms("UPI is great")).toBe(false);
  });
});

describe("helpers", () => {
  it("pulls the 12-digit UPI ref after a label, in every fixture style", () => {
    const refs = SMS_FIXTURES.filter((f) => f.upiDebit).map((f) => upiRef(f.text));
    expect(refs).toEqual(["634512345678", "628834410291", "634500112233", "634512987654", "634511223344", "634577889900"]);
    expect(upiRef("no ref here 12345")).toBeNull();
  });
  it("never takes a bare 12-digit number or a phone number", () => {
    expect(upiRef("Call 123456789012 for UPI help")).toBeNull();
    expect(upiRef("SMS BLOCK UPI to 7308080808")).toBeNull();
    expect(upiRef("Reference to account 123456789012")).toBeNull();
    expect(upiRef("RRN 123456789012 debited")).toBe("123456789012");
  });
  it("message id ignores case and spacing but not the date", () => {
    expect(smsMessageId("Sent  Rs 5\nUPI", "2026-12-10")).toBe(smsMessageId("sent rs 5 upi", "2026-12-10"));
    expect(smsMessageId("sent rs 5 upi", "2026-12-10")).not.toBe(smsMessageId("sent rs 5 upi", "2026-12-11"));
  });
  it("hashes tokens as sha256 hex", () => {
    expect(hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});
