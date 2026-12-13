export const SMS_FIXTURES: { name: string; text: string; upiDebit: boolean }[] = [
  {
    name: "HDFC sent",
    text: "Sent Rs.250.00\nFrom HDFC Bank A/C x1234\nTo SWIGGY\nOn 10/12/26\nRef 634512345678\nNot You? Call 18002586161/SMS BLOCK UPI to 7308080808",
    upiDebit: true,
  },
  {
    name: "ICICI debited",
    text: "ICICI Bank Acct XX305 debited for Rs 1200.00 on 10-Dec-26; Rahul Sharma credited. UPI:628834410291. Call 18002662 for dispute.",
    upiDebit: true,
  },
  {
    name: "SBI debit",
    text: "Dear UPI user A/C X4321 debited by 450.0 on date 10Dec26 trf to ZOMATO Refno 634500112233. If not you, call 1800111109. -SBI",
    upiDebit: true,
  },
  {
    name: "Axis debit",
    text: "Rs 75.00 debited from A/c no. XX9876 on 10-12-26 07:45:10 (UPI/P2M/634512987654/CHAIWALA). Not you? SMS BLOCK 9876 to 7308080808. -Axis Bank",
    upiDebit: true,
  },
  {
    name: "Kotak sent to handle",
    text: "Sent Rs.1,499.00 from Kotak Bank AC X5566 to amazon@apl on 10-12-26.UPI Ref 634511223344. Not you, https://kotak.com/fraud",
    upiDebit: true,
  },
  {
    name: "PhonePe paid",
    text: "Paid ₹320 to Blinkit using PhonePe UPI. UPI Ref No. 634577889900. Debited from XX1234.",
    upiDebit: true,
  },
  {
    name: "credit",
    text: "Rs 5000.00 credited to your A/c XX1234 on 10-12-26 by UPI from rahul@okaxis. UPI Ref 634500000001. -HDFC Bank",
    upiDebit: false,
  },
  {
    name: "OTP",
    text: "123456 is your OTP for UPI transaction of Rs 500 at Swiggy. Do not share. Amount will be debited from your account.",
    upiDebit: false,
  },
  {
    name: "autopay mandate created",
    text: "UPI Autopay mandate created for Netflix. Rs 649 will be debited on 12-Dec-26 from A/c XX1234. Ref 634500000002 -ICICI Bank",
    upiDebit: false,
  },
  {
    name: "collect request",
    text: "Swiggy has requested money Rs 250 from you on UPI. Approve using your UPI app. VPA swiggy@ybl. Do not pay if you do not know the sender.",
    upiDebit: false,
  },
  {
    name: "failed transaction",
    text: "Your UPI transaction of Rs 500 to rahul@okaxis could not be processed. Amount debited, if any, will be refunded in 3-5 days. Ref 634500000003 -Axis Bank",
    upiDebit: false,
  },
  {
    name: "promo",
    text: "Get flat Rs 100 cashback on UPI payments above Rs 500 this weekend! Pay with Paytm UPI. T&C apply",
    upiDebit: false,
  },
];
