Feature: บิลอยู่ในกลุ่มเดียวเสมอ และการเปลี่ยนกลุ่มไม่ทำให้ข้อมูลหาย

  Scenario: บิลบ้านอยู่ใน Home และ All Bills โดยไม่ซ้ำ
    Given a draft named "Rent" of 1200000 THB monthly due "2027-02-01"
    When I save the draft with bill type "Home"
    Then the saved bill shows once in "All Bills"
    And the saved bill shows once in "Home"
    And the saved bill is absent from "Vehicles"

  Scenario: เปลี่ยนจาก Vehicle เป็น Home แล้วบิลไม่ผูกกับรถ แต่ค่าที่พิมพ์ไว้ยังอยู่
    Given a draft named "Garage rent" of 90000 THB monthly due "2027-02-01"
    And the draft has vehicle "Civic" with renewal type "annual_tax"
    When I save the draft with bill type "Home"
    Then the saved bill is named "Garage rent"
    And the saved bill shows once in "Home"
    And the saved bill is absent from "Vehicles"

  Scenario: บิลในกลุ่มที่ผู้ใช้สร้างแสดงเฉพาะกลุ่มนั้นและ All Bills
    Given my own space "ครอบครัว"
    And a draft named "Netflix" of 41900 THB monthly due "2027-01-15"
    When I save the draft with bill type "ครอบครัว"
    Then the saved bill shows once in "All Bills"
    And the saved bill shows once in "ครอบครัว"
    And the saved bill is absent from "Home"

  Scenario: ชื่อกลุ่มที่แอปใช้อยู่แล้วใช้ซ้ำไม่ได้
    Then the space name "  all   bills " is reserved
    And the space name "Work" is allowed
