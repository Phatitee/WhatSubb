Feature: บิลรถอยู่ในรายการบิลเดิม โดยบิลทั่วไปไม่มีขั้นตอนเพิ่ม

  @C-01 @AC01
  Scenario: เพิ่มบิลทั่วไปได้โดยไม่ต้องเลือกรถ
    Given a bill "Netflix" of 41900 THB monthly due "2027-01-15" with no vehicle
    Then the bill is valid to save
    And the bill appears once in "All bills"
    And the bill does not appear in "Vehicles"

  @C-10 @C-11 @AC03 @AC05
  Scenario: สร้างรถและบิลภาษีรถ แล้วเห็นใน Schedule วันที่ถูกต้อง
    Given a vehicle "Civic"
    And a "annual_tax" bill for "Civic" of 115500 THB yearly due "2027-01-20"
    When I review the schedule on "2027-01-10"
    Then the bill is named "Annual vehicle tax · Civic"
    And the schedule shows "Annual vehicle tax · Civic" on "2027-01-20" exactly once
    And the bill appears once in "All bills"
    And the bill appears once in vehicle "Civic"

  @C-11 @C-15 @AC07
  Scenario: บิลต่ออายุรายปีเลื่อนไปปีถัดไปเมื่อบันทึกว่าจ่ายแล้ว
    Given a vehicle "Civic"
    And a "annual_tax" bill for "Civic" of 115500 THB yearly due "2027-01-20"
    When I mark the bill paid for "2027-01-20"
    Then the next due date is "2028-01-20"

  @C-31 @AC09
  Scenario: รายการจากใบเสร็จผูกรถได้เมื่อผู้ใช้เลือกเองเท่านั้น
    Given a receipt candidate "Compulsory Insurance" of 64521 THB yearly renewing "2028-01-05"
    When I confirm it without choosing a vehicle
    Then the confirmed bill has no vehicle
    When I confirm it with a renewal type but no vehicle
    Then the confirmation asks for a vehicle
