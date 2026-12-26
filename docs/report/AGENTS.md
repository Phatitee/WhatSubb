# Project report: rules for whoever updates it

The Thai project report lives in one Google Doc. This folder holds what the Doc is built from: diagram sources, rendered images, screenshots and these rules. Any person or agent can continue from here; nothing depends on one computer.

- Doc: <https://docs.google.com/document/d/1-5uXvEPnozsm5XuJb--fELKkexvZPSf9szrappnuscA/edit>
- Doc ID: `1-5uXvEPnozsm5XuJb--fELKkexvZPSf9szrappnuscA`
- The report describes `develop`, checked in code, migrations and tests. Work on an unmerged branch is not in the report.

## Tabs

| Tab ID | Tab | Holds |
|---|---|---|
| `t.0` | 1. รายงาน | The document submitted to the lecturer |
| `t.t9qtihkvfaw8` | 2. Progress | Log of each round (newest row on top), what is next, feature status, points to check |
| `t.ecboqf5snjmu` | 3. Use Case | Actors, use case list, diagrams |
| `t.exlck7hx79oi` | 4. Business Process และ Activity | Business process and activity diagrams |
| `t.4usfx7lmicu4` | 5. Sequence | One sequence diagram per use case |
| `t.34o32bes5dhw` | 6. ER และ Data Dictionary | ER diagrams, table list |
| `t.d22n2aiq6z7k` | 7. หน้าจอ (GUI) | Screenshots |
| `t.fostc9wepgbw` | 8. ประวัติเวอร์ชัน | Version log |
| `t.uvv9aepfeiox` | 9. ตารางโยงฟีเจอร์ | Feature → use case → diagram → test |

## What to update, and when

| What happened | Update |
|---|---|
| Any work round | Tab 2 only. No version bump |
| A user-visible flow changed | Use case table, its sequence diagram, and any activity or business process diagram that shows the flow |
| A new use case | Everything in the checklist below |
| A migration changed the schema | `render.sh er-`, then sections 3.7 to 3.9 (ER, data dictionary, normalization) and tab 6 |
| A screen changed | `tools/screenshots.sh`, then section 3.6 and tab 7 |
| A technology was added, removed or replaced | Sections 1.5 and 2.2, and the bibliography |
| Nothing in the system changed | Leave the report and the diagrams alone |

To find what changed since the last version, take the commit from tab 8 and run
`git log --oneline <commit>..origin/develop` and `git diff --stat <commit>..origin/develop -- apps components lib app`.

## Before every edit

1. Read the tab you are about to change from the live Doc. Never work from an old copy.
2. Edit only what changed. Do not regenerate a whole tab.
3. One writer at a time. Read again before each batch of edits, because indexes move.
4. Text a person wrote or edited stays as they wrote it. If it now disagrees with the system, do not rewrite it: note the disagreement in tab 2 for the authors.
5. Leave these to the authors, always: names, student IDs, advisers, course, year, acknowledgements, opinions, reasons for choosing a technology, chapter 5 conclusions. Marked gaps look like `[กรอก: …]` or `[ผู้จัดทำเขียน: …]`, highlighted in yellow. Clear the brackets and the highlight when one is filled. Fill one only with a fact the authors or the repository supply.
6. Never invent data, test results, user feedback or references. Open a source before citing it. If something cannot be verified, leave a marked gap.
7. Do not change the sharing settings of the Doc.

## Consistency checklist

After adding or changing a use case, check each line:

- [ ] Use case diagram (`uc-*.puml`) and the summary table 3.1
- [ ] Use case description table, same ID and name
- [ ] Sequence diagram `seq-ucNN.puml` with the main flow and the important failures
- [ ] Activity and business process diagrams that show the flow
- [ ] Screenshot, if the screen is new
- [ ] ER diagram and data dictionary, if tables changed
- [ ] Scope in section 1.3
- [ ] Tab 3, 4, 5, 6 or 7, matching the report
- [ ] Tab 9: feature code, use case, diagrams, tests
- [ ] Figure and table numbers, in captions, in sentences that cite them, and in the lists at the front
- [ ] Tab 2 and tab 8

IDs are stable. Use cases are `UC-01`, `UC-02`, …; add the next number and never reuse or renumber one. Feature codes (`C-xx`, `O-xx`) come from the Feature List and the [Roadmap](../../outputs/whatsubb-roadmap.md). Figures and tables are numbered by chapter (`รูปที่ 3.10`, `ตารางที่ 3.2`). When you insert one, renumber from the highest number down so that no two match midway.

## Versions

- Versions count up: 0.1, 0.2, 0.3.
- Write the version with the `develop` commit the report describes: `0.2 (abc1234)`.
- Bump when the report or a diagram changed. A Progress-only round does not bump.
- Add a row to tab 8 with version, date, commit and what changed.

## Diagrams

Everything is redrawn with one command. It needs Docker and nothing else.

```bash
bash docs/report/render.sh           # all diagrams
bash docs/report/render.sh seq-uc04  # only names starting with this
```

- `diagrams/*.puml` is the source. Edit it, never the PNG.
- `er-*.puml` and `schema.txt` are generated from the real migrations. Do not edit them by hand. A new table must be given a group in `tools/schema-to-puml.sql`; the command fails until it has one.
- Look at every PNG you changed: Thai text must be readable, with no boxes, cut-off words or overlaps.

Screenshots come from the running app with synthetic data and the Thai interface. Only `25-english.png` shows the English one:

```bash
npm ci
bash docs/report/tools/screenshots.sh
```

This repository is public. Never commit real bills, personal data, credentials, the sample report, or skill files.

## Replacing an image in the Doc

1. Commit and push the new PNG on your branch.
2. Build its address from the full commit SHA, so that the picture cannot change later:
   `https://raw.githubusercontent.com/Phatitee/WhatSubb/<full-sha>/docs/report/images/<name>.png` (screenshots are in `/screenshots/`).
3. Check that the address opens.
4. In the Doc, delete the old image, insert the new one at the same place, and keep its caption. Keep the proportions and fit it in 430 × 590 pt.
5. Do it in tab 1 and in the supporting tab that shows the same image.

## Writing rules

- Formal Thai academic style. Short sentences with a clear subject.
- State what the system does, with names, limits and numbers. Avoid praise and filler such as "ทันสมัย", "มีประสิทธิภาพสูง", "อย่างไร้รอยต่อ".
- Describe only what exists. Say plainly when a feature depends on configuration or is off by default.
- For other products write "ไม่พบข้อมูลในหน้าที่ศึกษา", not "ไม่รองรับ", unless the source says so.
- Quote buttons and messages exactly as the Thai interface shows them, for example เพิ่มบิล. The texts are in `lib/i18n/messages/`. Keep Feed as the name of that feature in use case names; its menu label is ฟีด.
- Cite as `[n]`, numbered as in the bibliography. Add new sources at the end with the date you opened them.
- Body text is Sarabun 16 pt, aligned left. Use the Doc's own heading styles: chapters Heading 1, sections Heading 2, subsections Heading 3. Table captions go above the table, figure captions below the figure. Both use the Subtitle style.
- The lists of contents, tables and figures in tab 1 are typed by hand. Change them together with a heading or caption.
- Do not put zero-width spaces in the Doc.

Optional helpers for agents: the skills `academic-paper-writer`, `humanizer`, `thai-docx`, `thai-pdf` and `word-equation` from <https://github.com/thaigqsoft/thai-doc-skills>. These rules win where they differ. Do not commit the skills or their fonts here.

## Without access to the Google Doc

1. Update the diagrams, screenshots and generated schema here, and commit them.
2. Do not create a second copy of the report in the repository.
3. In your handover or pull request, list the tab, the section and the exact text to change, so that someone with access can apply it.
4. Do not mark the round as recorded in tab 2 or tab 8 until it is in the Doc.

## Finish

Read the changed tabs back. Check that images appear, headings are in order, and every figure and table number cited in the text exists.
