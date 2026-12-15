Feature: ลงทะเบียนและเข้าสู่ระบบเพื่อใช้งานตัวติดตามบิลสมาชิก

  @C-16
  Scenario: Sign up, verify, then land in the app with your name shown
    Given a visitor "Ploy" signs up with "ploy@example.test" and password "correct-horse"
    When "Ploy" verifies her email with the 6-digit code sent to "ploy@example.test"
    Then she is signed in and the "/app/" header shows "Ploy"
