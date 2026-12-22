@payments-reminders
Feature: บันทึกการจ่ายเงินและอีเมลเตือนก่อนครบกำหนด

  @C-08
  Scenario: บันทึกวันและยอดที่จ่ายจริงแล้วเลื่อนรอบโดยคงวันที่ 31 ข้ามเดือนสั้น
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Rent" of 500000 satang monthly due "2028-01-31"
    When the payer records 512345 satang paid on "2028-01-30" for the "2028-01-31" round of "Rent"
    Then "Rent" is next due on "2028-02-29"
    And the payment history of "Rent" is "2028-01-30:512345"
    When the payer records 500000 satang paid on "2028-02-29" for the "2028-02-29" round of "Rent"
    Then "Rent" is next due on "2028-03-31"

  @C-08
  Scenario: กดยืนยันรอบเดิมซ้ำไม่บันทึกจ่ายสองครั้ง
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Internet" of 59900 satang monthly due "2028-01-15"
    When the payer records 59900 satang paid on "2028-01-15" for the "2028-01-15" round of "Internet"
    And the payer records 59900 satang paid on "2028-01-15" for the "2028-01-15" round of "Internet"
    Then "Internet" is next due on "2028-02-15"
    And the payment history of "Internet" is "2028-01-15:59900"

  @C-08
  Scenario: ยกเลิกการจ่ายที่บันทึกผิดแล้วรอบเดิมกลับมารอจ่ายและได้รับการเตือน
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Internet" of 59900 satang monthly due "2028-01-15"
    And the payer records 59900 satang paid on "2028-01-02" for the "2028-01-15" round of "Internet"
    When the payer undoes the last payment of "Internet"
    Then "Internet" is next due on "2028-01-15"
    And the payment history of "Internet" is ""
    When the reminder worker runs at "2028-01-12T09:00:00+07:00"
    Then the reminder emails just sent are for "Internet due 2028-01-15"

  @C-08
  Scenario: จ่ายงวดสุดท้ายแล้วรายการปิด ไม่รับการจ่ายเพิ่มและไม่เตือนอีก
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Phone" of 100000 satang due "2028-01-20" with 2 of 3 instalments paid
    When the payer records 100000 satang paid on "2028-01-05" for the "2028-01-20" round of "Phone"
    Then "Phone" has no next due date
    And another payment for "Phone" is refused
    When the reminder worker runs at "2028-01-17T09:00:00+07:00"
    Then no reminder email is sent

  @C-20
  Scenario: เตือนก่อนครบกำหนด 3 วันเวลา 09:00 ตามเวลาบัญชี และส่งครั้งเดียว
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Cloud" of 9900 satang monthly due "2028-01-25"
    When the reminder worker runs at "2028-01-22T08:59:00+07:00"
    Then no reminder email is sent
    When the reminder worker runs at "2028-01-22T09:00:00+07:00"
    Then the reminder emails just sent are for "Cloud due 2028-01-25"
    And the last reminder email shows "99.00 THB"
    When the reminder worker runs at "2028-01-22T10:00:00+07:00"
    Then no reminder email is sent

  @C-20 @C-08
  Scenario: จ่ายก่อนวันเตือนแล้วไม่เตือนรอบที่จ่าย แต่ยังเตือนรอบถัดไป
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Cloud" of 9900 satang monthly due "2028-01-25"
    When the payer records 9900 satang paid on "2028-01-10" for the "2028-01-25" round of "Cloud"
    And the reminder worker runs at "2028-01-22T09:00:00+07:00"
    Then no reminder email is sent
    When the reminder worker runs at "2028-02-22T09:00:00+07:00"
    Then the reminder emails just sent are for "Cloud due 2028-02-25"

  @C-04 @C-20
  Scenario: ช่วงทดลองใช้ได้รับการเตือนก่อนเริ่มเก็บเงินจริง
    Given a payer signed in on "2028-03-01"
    And the payer tracks "VideoTrial" of 34900 satang monthly due "2028-03-12" with a trial ending "2028-03-10"
    When the reminder worker runs at "2028-03-07T09:00:00+07:00"
    Then the reminder emails just sent are for "VideoTrial due 2028-03-10"

  @C-21
  Scenario: ตั้งช่วงเตือนหลายช่วงต่อรายการ แต่ละช่วงส่งหนึ่งครั้ง
    Given a payer signed in on "2028-01-01"
    And the payer tracks "CarTax" of 164000 satang monthly due "2028-03-31"
    And the payer is reminded about "CarTax" 30, 7 and 1 days before
    When the reminder worker runs at "2028-03-01T09:00:00+07:00"
    Then the reminder emails just sent are for "CarTax due 2028-03-31"
    When the reminder worker runs at "2028-03-24T09:00:00+07:00"
    Then the reminder emails just sent are for "CarTax due 2028-03-31"
    When the reminder worker runs at "2028-03-28T09:00:00+07:00"
    Then no reminder email is sent
    When the reminder worker runs at "2028-03-30T09:00:00+07:00"
    Then the reminder emails just sent are for "CarTax due 2028-03-31"

  @C-21
  Scenario: ปิดการเตือนได้ทั้งรายรายการและทั้งบัญชี
    Given a payer signed in on "2028-01-01"
    And the payer tracks "Muted" of 10000 satang monthly due "2028-01-25"
    And the payer tracks "Audible" of 20000 satang monthly due "2028-01-25"
    When the payer turns reminders off for "Muted"
    And the reminder worker runs at "2028-01-22T09:00:00+07:00"
    Then the reminder emails just sent are for "Audible due 2028-01-25"
    When the payer turns reminders off for the whole account
    And the reminder worker runs at "2028-02-22T09:00:00+07:00"
    Then no reminder email is sent
