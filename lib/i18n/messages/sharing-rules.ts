import { defineCatalog } from "../index";

export const sharingRulesCatalog = defineCatalog({
  en: {
    netflix:
      "Netflix accounts can’t be shared outside your household, except with a paid extra member.",
    spotify:
      "Spotify’s family plan is for family members who live at the same address.",
    youtube:
      "A YouTube family plan is for up to 5 family members who live in the family manager’s household.",
    apple:
      "Apple lets you share with up to 5 family members in one Family Sharing group.",
  },
  th: {
    netflix:
      "บัญชี Netflix ไม่สามารถแชร์นอกครัวเรือนเดียวกันได้ ยกเว้นการเพิ่มสมาชิกเสริมแบบมีค่าใช้จ่าย",
    spotify:
      "แพ็กเกจ Family ของ Spotify สำหรับสมาชิกในครอบครัวที่อาศัยอยู่ตามที่อยู่เดียวกัน",
    youtube:
      "แพ็กเกจ Family ของ YouTube สำหรับสมาชิกในครอบครัวสูงสุด 5 คนที่อาศัยอยู่ในครัวเรือนเดียวกับผู้จัดการครอบครัว",
    apple:
      "Apple อนุญาตให้แชร์กับสมาชิกในครอบครัวได้สูงสุด 5 คนในกลุ่ม Family Sharing เดียวกัน",
  },
});
