Feature: หารบิลกับเพื่อน โดยยอดรวมเท่าบิลเสมอและบิลเดิมไม่เปลี่ยน

  Scenario: หารเท่ากันลงตัว
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy, Ton"
    When the collection job runs on "2027-01-12"
    Then the split has 1 period
    And each friend owes "104.75" THB for "2027-01-15"
    And the owner's share for "2027-01-15" is "104.75" THB

  Scenario: เศษสตางค์เป็นของเจ้าของบิล
    Given a shared bill "StreamBox" of "100.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy"
    When the collection job runs on "2027-01-12"
    Then each friend owes "33.33" THB for "2027-01-15"
    And the owner's share for "2027-01-15" is "33.34" THB

  Scenario Outline: ยอดที่กำหนดเองต้องรวมกันเท่าบิล
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    When the owner enters "<owner>" for themself and "<friend>" for one friend
    Then the custom split is "<result>"

    Examples:
      | owner  | friend | result   |
      | 119.00 | 300.00 | saved    |
      | 119.00 | 299.99 | rejected |
      | 119.01 | 300.00 | rejected |

  Scenario: รันงานซ้ำแล้วไม่มีรอบซ้ำ
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy, Ton"
    When the collection job runs on "2027-01-11"
    Then the split has 0 periods
    When the collection job runs on "2027-01-12"
    And the collection job runs on "2027-01-12"
    Then the split has 1 period

  Scenario: ราคาใหม่ใช้กับรอบหน้าเท่านั้น
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy, Ton"
    When the collection job runs on "2027-01-12"
    And the bill's price changes to "449.00"
    And the collection job runs on "2027-02-12"
    Then each friend owes "104.75" THB for "2027-01-15"
    And each friend owes "112.25" THB for "2027-02-15"

  Scenario: ยอดค้างยกไปแยกบรรทัด ไม่รวมกับยอดใหม่
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy, Ton"
    When the collection job runs on "2027-01-12"
    And the owner marks "Nok" as paid for "2027-01-15"
    And the owner skips "Ploy" for "2027-01-15"
    And the collection job runs on "2027-02-12"
    Then each friend owes "104.75" THB for "2027-02-15"
    And the carried balance is "104.75" THB from "Ton" only

  Scenario: ส่ง QR ไม่ใช่การจ่าย เจ้าของเท่านั้นที่ยืนยันและย้อนกลับได้
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy, Ton"
    When the collection job runs on "2027-01-12"
    And the owner makes a PromptPay QR for "Nok" with phone "0891234567"
    Then the QR asks for "104.75" baht to "0066891234567" with a valid checksum
    And the split shows "0.00" collected and "314.25" outstanding
    When the owner marks "Nok" as paid for "2027-01-15"
    Then the split shows "104.75" collected and "209.50" outstanding
    When the owner undoes "Nok" for "2027-01-15"
    Then the split shows "0.00" collected and "314.25" outstanding

  Scenario: ยอดบิลและประมาณการยังเป็นยอดเต็ม
    Given a shared bill "StreamBox" of "419.00" THB monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy, Ton"
    When the collection job runs on "2027-01-12"
    And the owner marks "Nok" as paid for "2027-01-15"
    Then the bill is still "419.00" THB
    And the forecast from "2027-01-01" to "2027-04-01" is still "1257.00" THB

  Scenario: ไม่รับเลขบัตรประชาชน
    Then the PromptPay number "1234567890123" is refused as a national ID
    And the PromptPay number "0891234567" is accepted

  Scenario: บิลสกุลเงินอื่นไม่ถูกแปลงให้
    Given a shared bill "CloudBox" of "20.00" USD monthly due "2027-01-15"
    And the bill is split equally with "Nok, Ploy"
    When the collection job runs on "2027-01-12"
    Then each friend owes "6.66" USD for "2027-01-15"
    And a QR cannot be made until the owner enters baht
    When the owner enters "720.00" baht for "2027-01-15"
    Then each friend owes "240.00" THB for "2027-01-15"
