Feature: เพิ่มบิลจากแม่แบบ และรู้ว่าบิลตัดจากวิธีชำระไหน

  Scenario Outline: แม่แบบกรอกข้อมูลบิลให้ แต่ไม่ใส่ราคา
    When I search the templates for "<คำค้น>" in Thai
    And I start a bill from the first template
    Then the new bill is named "<ชื่อ>" with cycle "<รอบ>" and category "<หมวด>"
    And the new bill has no amount

    Examples:
      | คำค้น   | ชื่อ          | รอบ      | หมวด             |
      | netflix | Netflix       | monthly  | subscription     |
      | กฟน     | ค่าไฟ (กฟน.)  | variable | home_utilities   |
      | ประกันสุขภาพ | ประกันสุขภาพ | annual | insurance_health |

  Scenario: ยอดตามวิธีชำระรวมเท่ายอดเดิม และแสดงบิลที่ยังไม่ระบุ
    Given today is "2027-01-10" for my payment methods
    And a 349.00 THB monthly bill due "2027-01-15" paid with "Card"
    And a 100.00 THB monthly bill due "2027-01-20" paid with "Cash"
    And a 50.00 THB monthly bill due "2027-01-22" without a method
    And a 20.00 USD monthly bill due "2027-01-25" paid with "Card"
    Then the next 30 days in THB are "Card 349.00, Cash 100.00, none 50.00" and make 499.00
    And the next 30 days in USD are "Card 20.00" and make 20.00
    And the 12-month forecast by method equals the existing forecast in every month

  @payment-methods
  Scenario Outline: ไม่รับเลขบัตรเต็ม วันหมดอายุ หรือ CVV
    When I save a payment method called "<ข้อความ>"
    Then the payment method is refused without repeating what I typed
    And I have 0 payment methods

    Examples:
      | ข้อความ             |
      | 4111 1111 1111 1111 |
      | ๔๑๑๑๑๑๑๑๑๑๑๑๑๑๑๑    |
      | Visa 12/28          |
      | CVV 123             |

  @payment-methods
  Scenario: ลบวิธีชำระแล้วบิลยังอยู่และไม่ระบุวิธีชำระ
    Given I saved a payment method called "Everyday card"
    And a saved bill paid with that method due "2027-02-01"
    When I delete that payment method
    Then the saved bill is still due "2027-02-01" with no payment method
    And I have 0 payment methods
