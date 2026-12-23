Feature: Feed ช่วยตัดสินใจจากราคาที่ยืนยันแล้ว โดยไม่แตะบิลจริง

  Scenario: บิลขึ้นราคา แล้วเทียบสามทางเลือกก่อนตัดสินใจ
    Given I track "Streambox" at 45900 THB monthly, next due "2027-01-05"
    And I paid 41900 THB for the bill due "2026-11-05"
    And I paid 45900 THB for the bill due "2026-12-05"
    When I open Feed on "2026-12-22"
    Then my bill increased by 4000 THB
    When I preview a switch to 39900 THB monthly
    Then keeping it costs 550800 THB over 12 months
    And switching saves an estimated 72000 THB over 12 months
    And not renewing avoids an estimated 550800 THB over 12 months
    And my bill has not changed

  Scenario: ราคาเท่าเดิมแต่จอลดลง ไม่นับเป็นการขึ้นราคาหรือการประหยัด
    Given I track "Streambox" at 45900 THB monthly, next due "2027-01-05"
    And I paid 45900 THB for the bill due "2026-11-05"
    And I paid 45900 THB for the bill due "2026-12-05"
    When I open Feed on "2026-12-22"
    Then there is no price increase
    When the plan goes from 4 screens to 2 screens
    Then the change is a downgrade

  Scenario: Bundle บอกยอดประหยัดหลังตอบครบว่าใช้ผู้ให้บริการไหน
    Given I track "Streambox" at 16900 THB monthly, next due "2027-01-05"
    And a "nimbus" "Home 500" bundle at 79900 THB monthly
    When I open Feed on "2026-12-22"
    Then the offer needs an answer about "internet_provider"
    When I answer that I use "nimbus" "Home 500" at 69900 THB a month
    Then I am eligible for the offer
    And the offer saves an estimated 6900 THB a month

  Scenario: โปรช่วงแรกคิดราคาเต็มปี และไม่ใช่ของสมาชิกปัจจุบัน
    Given an introductory offer of 7900 THB for the first 3 months, then 14900 THB monthly
    Then the offer costs 142000 THB over 12 months
    And its label says the introductory price is a total
    And someone who already subscribes is not eligible
