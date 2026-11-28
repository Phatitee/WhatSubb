Feature: สรุปค่าใช้จ่ายและบิลถัดไปจากรายการที่ผู้ใช้กรอก

  @BR-03 @BR-04
  Scenario: รายการที่ไม่ทราบวันบิลยังนับในยอดเฉลี่ยและแยกตามสกุลเงิน
    Given the tracker has these subscriptions:
      | name     | amountInMinorUnits | currency | cycle   | nextBillingDate |
      | Music    | 13900              | THB      | monthly | 2026-11-28      |
      | Storage  | 120000             | THB      | annual  |                 |
      | Media    | 1000               | USD      | monthly | 2026-11-27      |
    When I review the tracker on "2026-11-28"
    Then the monthly average is 239 THB
    And the monthly average is 10 USD
    And the only upcoming bill is "Music"
