@discovery
Feature: ค้นหา subscription อัตโนมัติจากอีเมลและใบเสร็จ โดยผู้ใช้ยืนยันก่อนบันทึก

  @TRK-08 @C-31
  Scenario: เชื่อมต่อ Gmail แล้วรอให้ผู้ใช้เลือกช่วงเวลาก่อนค้นหา
    Given a user with Gmail connected
    Then no Gmail search has started
    When the user searches Gmail for the last 365 days
    Then the only Gmail search covers 365 days

  @TRK-08 @C-31
  Scenario: รายการที่ระบบพบรอยืนยันและยังไม่นับในยอดรวมจนกว่าผู้ใช้ยืนยัน
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account          | paidOn     | amount | cycle   |
      | StreamBox | me@example.test  | 2026-12-01 | 149.00 | Monthly |
    When the mailbox is synced
    Then 1 item is waiting for review
    And the confirmed monthly total is 0 satang THB
    And no reminder is scheduled
    When the user confirms "StreamBox"
    Then 0 items are waiting for review
    And the confirmed monthly total is 14900 satang THB
    And "StreamBox" is tracked monthly at 14900 satang

  @TRK-08 @DOC-03
  Scenario: ใบเสร็จรายเดือนสามฉบับรวมเป็นรายการเดียว และบันทึกการจ่ายครบทุกครั้ง
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account         | paidOn     | amount | cycle |
      | StreamBox | me@example.test | 2026-10-05 | 149.00 |       |
      | StreamBox | me@example.test | 2026-11-05 | 149.00 |       |
      | StreamBox | me@example.test | 2026-12-05 | 149.00 |       |
    When the mailbox is synced
    Then 1 item is waiting for review
    When the user confirms "StreamBox"
    Then "StreamBox" is tracked monthly at 14900 satang
    And "StreamBox" is next billed on "2027-01-05"
    And "StreamBox" has 3 payments totalling 44700 satang

  @DOC-04
  Scenario: ใบเสร็จฉบับเดียวกันจากการสแกนและอีเมลนับการจ่ายครั้งเดียว
    Given a user with Gmail connected
    And the user scans a receipt from "CloudDrive" numbered "CD-7781" for 79.00 paid "2026-12-04"
    And Gmail holds these receipts:
      | merchant   | account         | paidOn     | amount | cycle   | invoice |
      | CloudDrive | me@example.test | 2026-12-04 | 79.00  | Monthly | CD-7781 |
    When the mailbox is synced
    And the mailbox is synced
    Then 1 item is waiting for review
    When the user confirms "CloudDrive"
    Then "CloudDrive" has 1 payments totalling 7900 satang

  @DOC-04
  Scenario: บริการเดียวกันคนละบัญชีเรียกเก็บแยกเป็นคนละรายการ
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account             | paidOn     | amount | cycle   |
      | StreamBox | first@example.test  | 2026-12-01 | 149.00 | Monthly |
      | StreamBox | second@example.test | 2026-12-01 | 149.00 | Monthly |
    When the mailbox is synced
    Then 2 items are waiting for review

  @TRK-08
  Scenario: โปรโมชั่น ตัดเงินไม่สำเร็จ คืนเงิน และยกเลิก ไม่กลายเป็นรายการ
    Given a user with Gmail connected
    And Gmail holds these other emails:
      | subject                | body                                      |
      | 50% off StreamBox      | Special offer: subscribe now for THB 99.00 |
      | Payment failed         | Your card was declined. Amount: THB 149.00 |
      | Refund issued          | We refunded THB 149.00                     |
      | Subscription cancelled | Your subscription has been cancelled.      |
    And Gmail holds these receipts:
      | merchant | account         | paidOn     | amount | cycle   |
      | MusicHub | me@example.test | 2026-12-02 | 129.00 | Monthly |
    When the mailbox is synced
    Then the items waiting for review are "MusicHub"

  @C-31
  Scenario: ข้อมูลไม่ครบยืนยันไม่ได้จนกว่าผู้ใช้จะกรอกรอบจ่าย
    Given a user with Gmail connected
    And Gmail holds these subscription receipts without a cycle:
      | merchant | account         | paidOn     | amount |
      | FitApp   | me@example.test | 2026-12-01 | 199.00 |
    When the mailbox is synced
    Then confirming "FitApp" is refused for its missing billing cycle
    And 1 item is waiting for review
    And the confirmed monthly total is 0 satang THB
    When the user confirms "FitApp" as monthly
    Then "FitApp" is tracked monthly at 19900 satang

  @C-31
  Scenario: ราคาใหม่ไม่แก้รายการเดิมจนกว่าผู้ใช้ยอมรับ
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account         | paidOn     | amount | cycle   |
      | StreamBox | me@example.test | 2026-12-01 | 149.00 | Monthly |
    And the mailbox is synced
    And the user confirms "StreamBox"
    When Gmail receives these receipts on "2027-01-02":
      | merchant  | account         | paidOn     | amount | cycle   |
      | StreamBox | me@example.test | 2027-01-01 | 179.00 | Monthly |
    Then 1 item is waiting for review
    And "StreamBox" is tracked monthly at 14900 satang
    When the user accepts the new price of "StreamBox"
    Then "StreamBox" is tracked monthly at 17900 satang

  @DOC-03
  Scenario: ข้ามใบเสร็จฉบับเดียวยังพบบิลถัดไป แต่เลิกใช้บริการแล้วไม่เสนออีก
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account         | paidOn     | amount | cycle   |
      | FitApp    | me@example.test | 2026-12-01 | 199.00 | Monthly |
      | StreamBox | me@example.test | 2026-12-01 | 149.00 | Monthly |
    And the mailbox is synced
    And the user dismisses "FitApp" as "evidence"
    And the user dismisses "StreamBox" as "stop_service"
    When Gmail receives these receipts on "2027-01-02":
      | merchant  | account         | paidOn     | amount | cycle   |
      | FitApp    | me@example.test | 2027-01-01 | 199.00 | Monthly |
      | StreamBox | me@example.test | 2027-01-01 | 149.00 | Monthly |
    Then the items waiting for review are "FitApp"

  @C-17
  Scenario: บัญชีอื่นมองไม่เห็นและยืนยันรายการที่พบของเราไม่ได้
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account         | paidOn     | amount | cycle   |
      | StreamBox | me@example.test | 2026-12-01 | 149.00 | Monthly |
    When the mailbox is synced
    Then another user cannot see or confirm "StreamBox"
    And 1 item is waiting for review

  @DOC-02
  Scenario: สิทธิ์ Gmail ถูกเพิกถอนแล้วแจ้งให้เชื่อมใหม่ โดยรายการเดิมยังอยู่
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account         | paidOn     | amount | cycle   |
      | StreamBox | me@example.test | 2026-12-01 | 149.00 | Monthly |
    And the mailbox is synced
    And the user's Gmail access is revoked
    When Gmail receives these receipts on "2026-12-20":
      | merchant | account         | paidOn     | amount | cycle   |
      | MusicHub | me@example.test | 2026-12-12 | 129.00 | Monthly |
    Then the user is asked to reconnect Gmail
    And the items waiting for review are "StreamBox"

  @TRK-08 @C-31
  Scenario: อีเมลในสแปมและถังขยะไม่กลายเป็นรายการ
    Given a user with Gmail connected
    When Gmail receives these receipts on "2026-12-20":
      | merchant  | account         | paidOn     | amount | cycle   | folder |
      | SpamBox   | me@example.test | 2026-12-19 | 99.00  | Monthly | spam   |
      | TrashBox  | me@example.test | 2026-12-19 | 89.00  | Monthly | trash  |
      | StreamBox | me@example.test | 2026-12-19 | 149.00 | Monthly | inbox  |
    Then the items waiting for review are "StreamBox"

  @TRK-08 @C-31
  Scenario: ใบเสร็จซื้อครั้งเดียวไม่เปิดการ์ดรอตรวจสอบ แต่บิลสมาชิกและค่าบริการรายเดือนยังพบครบพร้อมราคา
    Given a user with Gmail connected
    And Gmail holds ordinary one-off purchase receipts with ads and footers
    And Gmail holds real recurring subscription and Thai bill receipts with HTML next-line totals
    When the mailbox is synced
    Then the items waiting for review are "AIS Postpaid, GrabUnlimited, Netflix, Upwork Freelancer Plus"
    And "Netflix" waiting for review has amount 41900 satang THB
    And "GrabUnlimited" waiting for review has amount 1900 satang THB
    And "Upwork Freelancer Plus" waiting for review has amount 2000 satang USD
    And "AIS Postpaid" waiting for review has amount 64093 satang THB

  @TRK-08 @C-31
  Scenario: ใบเสร็จที่ไม่มีคำว่าสมาชิกถูกเก็บเงียบไว้ก่อน และจะเปิดการ์ดเมื่อมีรูปแบบจ่ายซ้ำสม่ำเสมอ
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant    | account         | paidOn     | amount | cycle |
      | StudioCloud | me@example.test | 2026-11-05 | 299.00 |       |
    When the mailbox is synced
    Then 0 items are waiting for review
    And no sync summary notification was created
    When Gmail receives these receipts on "2026-12-06":
      | merchant    | account         | paidOn     | amount | cycle |
      | StudioCloud | me@example.test | 2026-12-05 | 299.00 |       |
    Then the items waiting for review are "StudioCloud"
    And "StudioCloud" waiting for review has amount 29900 satang THB

  @TRK-08 @C-31
  Scenario: ใบเสร็จที่ไม่มีคำว่าสมาชิกยังจับคู่ต่ออายุกับบิลที่ติดตามอยู่แล้วได้
    Given a user with Gmail connected
    And Gmail holds these receipts:
      | merchant  | account         | paidOn     | amount | cycle   |
      | StreamBox | me@example.test | 2026-12-01 | 149.00 | Monthly |
    And the mailbox is synced
    And the user confirms "StreamBox"
    When Gmail receives these receipts on "2027-01-02":
      | merchant  | account         | paidOn     | amount | cycle |
      | StreamBox | me@example.test | 2027-01-01 | 149.00 |       |
    Then 0 items are waiting for review
    And "StreamBox" has 2 payments totalling 29800 satang
    And "StreamBox" is next billed on "2027-02-01"

  @TRK-08 @C-31
  Scenario: ใบเสร็จ Stripe, Apple, Google Play และค่าไฟพบชื่อบริการและราคาถูก ส่วนปุ่มจัดการหรือโฆษณาในใบเสร็จทั่วไปไม่เปิดการ์ด
    Given a user with Gmail connected
    And Gmail holds realistic one-off receipts with membership CTAs and hotel dates
    And Gmail holds realistic Stripe, Apple, Google Play and Thai electricity receipts
    When the mailbox is synced
    Then the items waiting for review are "Claude Pro, MEA, YouTube Premium, iCloud+"
    And "Claude Pro" waiting for review has amount 2000 satang USD
    And "iCloud+" waiting for review has amount 9900 satang THB
    And "YouTube Premium" waiting for review has amount 17900 satang THB
    And "MEA" waiting for review has amount 124550 satang THB
