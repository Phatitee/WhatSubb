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

  @C-03
  Scenario: รอบจ่ายทุกรูปแบบคำนวณยอดเฉลี่ยตามภาคผนวก ก และแยกสกุลเงิน
    Given the tracker has these billing-cycle subscriptions:
      | name       | amountInMinorUnits | currency | cycle          | nextBillingDate | cycleInterval | installmentsTotal | installmentsPaid | variableRecentAmounts | customDates                |
      | YearlyTax  | 120000             | THB      | annual         | 2026-12-20      |               |                   |                  |                       |                            |
      | Tutoring   | 10000              | THB      | weekly         | 2026-12-18      |               |                   |                  |                       |                            |
      | Filter     | 90000              | THB      | every_n_months | 2027-01-15      | 3             |                   |                  |                       |                            |
      | License    | 120000             | THB      | every_n_years  | 2030-05-01      | 5             |                   |                  |                       |                            |
      | Insurance  | 100000             | THB      | installments   | 2026-12-25      |               | 10                | 2                |                       |                            |
      | PaidOff    | 500000             | THB      | installments   | 2026-12-16      |               | 6                 | 6                |                       |                            |
      | Electric   | 100000             | THB      | variable       | 2026-12-22      |               |                   |                  | 90000,120000,150000,180000 |                       |
      | Tuition    | 3000000            | THB      | custom_dates   |                 |               |                   |                  |                       | 5-15:1500000;11-15:1500000 |
      | CarRepair  | 500000             | THB      | one_time       | 2026-12-17      |               |                   |                  |                       |                            |
      | CloudUSD   | 1000               | USD      | weekly         | 2026-12-19      |               |                   |                  |                       |                            |
    When I review the tracker on "2026-12-15"
    Then the display monthly average is "5853.33" THB
    And the display monthly average is "43.33" USD
    And "Electric" is flagged as an estimate
    And "PaidOff" is closed and excluded from upcoming bills
    And "CarRepair" is included in upcoming bills

  @C-04
  Scenario: ช่วงทดลองใช้เก็บวันหมดทดลองแยกจากวันเริ่มเก็บเงินจริงและแสดงในบิลถัดไป
    Given the tracker has these billing-cycle subscriptions:
      | name          | amountInMinorUnits | currency | cycle   | nextBillingDate | trialEndDate |
      | VideoTrial    | 34900              | THB      | monthly | 2026-12-20      | 2026-12-18   |
      | RegularMusic  | 13900              | THB      | monthly | 2026-12-19      |              |
    When I review the tracker on "2026-12-15"
    Then the upcoming bills in order are "VideoTrial, RegularMusic"
    And "VideoTrial" is in trial ending "2026-12-18" with first charge "2026-12-20"
