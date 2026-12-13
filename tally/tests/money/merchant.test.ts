import { describe, expect, it } from "vitest";
import { merchantKey } from "@/lib/merchant";

describe("merchantKey", () => {
  it("strips everything after *", () => {
    expect(merchantKey("SWIGGY*BANGALORE")).toBe("swiggy");
  });
  it("strips everything after ' - '", () => {
    expect(merchantKey("Amazon - Order 123")).toBe("amazon");
  });
  it("lowercases and removes non-alphanumerics", () => {
    expect(merchantKey("Zepto Marketplace Pvt Ltd")).toBe("zeptomarketplacepvtltd");
  });
});

import { tidyMerchant } from "@/lib/merchant";

describe("tidyMerchant", () => {
  const t = tidyMerchant;
  it("trims and collapses spaces", () => expect(t("  Big   Basket  ")).toBe("Big Basket"));
  it("strips domain suffixes", () => {
    expect(t("Amazon.in")).toBe("Amazon");
    expect(t("Flipkart.com")).toBe("Flipkart");
    expect(t("Myntra.co.in")).toBe("Myntra");
  });
  it("strips company suffixes with or without dots and commas", () => {
    expect(t("Zepto Pvt Ltd")).toBe("Zepto");
    expect(t("Zepto Pvt. Ltd.")).toBe("Zepto");
    expect(t("Zepto Private Limited")).toBe("Zepto");
    expect(t("Zepto, Ltd")).toBe("Zepto");
    expect(t("Zepto Limited")).toBe("Zepto");
    expect(t("Zepto LLP")).toBe("Zepto");
    expect(t("Zepto Inc.")).toBe("Zepto");
    expect(t("Zepto PVT LTD")).toBe("Zepto");
  });
  it("strips trailing product words", () => {
    expect(t("Jio Prepaid")).toBe("Jio");
    expect(t("Jio Prepaid recharge")).toBe("Jio");
    expect(t("Airtel Postpaid")).toBe("Airtel");
    expect(t("Airtel Recharge")).toBe("Airtel");
  });
  it("applies the alias map on the merchant key", () => {
    expect(t("Disney+ Hotstar")).toBe("Hotstar");
    expect(t("DisneyHotstar")).toBe("Hotstar");
    expect(t("JioHotstar")).toBe("Hotstar");
    expect(t("Bundl Technologies Pvt Ltd")).toBe("Swiggy");
    expect(t("ZOMATO")).toBe("Zomato");
    expect(t("Zomato Ltd")).toBe("Zomato");
    expect(t("Amazon Pay")).toBe("Amazon");
    expect(t("Amazon Seller Services Pvt Ltd")).toBe("Amazon");
    expect(t("One97 Communications Limited")).toBe("Paytm");
  });
  it("title-cases multi-word ALL CAPS names, keeps acronyms, leaves mixed case and single words", () => {
    expect(t("ACME TECHNOLOGIES PVT LTD")).toBe("Acme Technologies");
    expect(t("IndiGo")).toBe("IndiGo");
    expect(t("boAt")).toBe("boAt");
    expect(t("IRCTC")).toBe("IRCTC");
    expect(t("OLA")).toBe("OLA");
    expect(t("AMAZON")).toBe("AMAZON");
    expect(t("HDFC BANK")).toBe("HDFC Bank");
    expect(t("BESCOM ELECTRICITY BILL")).toBe("BESCOM Electricity Bill");
    expect(t("SBI CARDS AND PAYMENT SERVICES")).toBe("SBI Cards And Payment Services");
  });
  it("never returns empty: falls back to the trimmed original", () => {
    expect(t("  , Ltd ")).toBe(", Ltd");
    expect(t(".com")).toBe(".com");
  });
  it("leaves UPI addresses untouched", () => expect(t("rahul@okaxis")).toBe("rahul@okaxis"));
  it("null stays null", () => expect(t(null)).toBeNull());
});
