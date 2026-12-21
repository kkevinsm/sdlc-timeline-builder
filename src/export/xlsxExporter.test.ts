import assert from "node:assert/strict";
import { describe, it } from "node:test";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { createDefaultProject } from "@/constants/defaults";
import { buildProjectXlsxWorkbook } from "@/export/xlsxExporter";

describe("xlsxExporter dynamic formulas", () => {
  it("generates 2026-2027 holiday sheet, live WORKDAY cascade formulas, workday validation, and Gantt conditional formatting", async () => {
    const project = createDefaultProject("id");
    const page = project.pages[0];
    page.dateMode = "day";
    page.workDays = [1, 2, 3, 4, 5];
    page.months = [
      { id: "2026-04", name: "April", year: 2026, weeks: [1, 2, 3, 4] },
      { id: "2026-05", name: "Mei", year: 2026, weeks: [1, 2, 3, 4, 5] },
    ];
    page.rows = [
      { id: "g1", type: "group", name: "Fase 1" },
      {
        id: "t1",
        type: "task",
        name: "Task Awal",
        owner: "Budi",
        bar: {
          sd: "2026-04-01",
          ed: "2026-04-02",
          status: "done",
          progress: 100,
        },
      },
      {
        id: "t2",
        type: "task",
        name: "Task Lanjutan (FS)",
        owner: "Ani",
        deps: [{ id: "t1", type: "FS" }],
        bar: {
          sd: "2026-04-06", // skips 2026-04-03 Good Friday & weekend
          ed: "2026-04-08",
          status: "inprogress",
          progress: 50,
        },
      },
      {
        id: "t3",
        type: "task",
        name: "Milestone Go-Live",
        owner: "PMO",
        bar: {
          sd: "2026-04-09",
          ed: "2026-04-09",
          ms: true,
          status: "notstarted",
          progress: 0,
        },
      },
    ];

    const wb = buildProjectXlsxWorkbook(project, {
      lang: "id",
      showDuration: true,
      showStatus: true,
      showOwner: true,
      showDeps: true,
      pageIds: [page.id],
    });

    // 1. Holidays sheet has 2026 & 2027 Indonesian national holidays
    const holidaySheet = wb.getWorksheet("Hari Libur 2026-2027");
    assert.ok(holidaySheet, "Hari Libur 2026-2027 sheet should exist");
    const holidayDates: string[] = [];
    holidaySheet.eachRow((row, rNum) => {
      if (rNum === 1) return;
      const v = row.getCell(1).value;
      if (v instanceof Date) {
        holidayDates.push(v.toISOString().slice(0, 10));
      }
    });
    assert.ok(holidayDates.includes("2026-04-03"), "includes 2026 Good Friday");
    assert.ok(holidayDates.includes("2026-08-17"), "includes 2026 Independence Day");
    assert.ok(holidayDates.includes("2027-01-01"), "includes 2027 New Year");
    assert.ok(holidayDates.includes("2027-08-17"), "includes 2027 Independence Day");

    // 2. Gantt sheet structure
    const gantt = wb.getWorksheet(page.name);
    assert.ok(gantt, "Gantt sheet should exist");
    assert.equal(gantt.getRow(3).hidden, true, "Row 3 (col start dates) hidden");
    assert.equal(gantt.getRow(4).hidden, true, "Row 4 (col end dates) hidden");

    // Columns: A=Task, B=PIC, C=Mulai, D=Selesai, E=HK, F=Progress, G=Status, H=Dependensi
    // Row 7 = Group, Row 8 = t1, Row 9 = t2, Row 10 = t3
    const groupStart = gantt.getCell("C7").value as { formula?: string };
    assert.equal(groupStart.formula, "MIN(C8:C10)");

    const t1End = gantt.getCell("D8").value as { formula?: string };
    assert.match(t1End.formula || "", /^IF\(ISNUMBER\(C8\),WORKDAY\(C8-1,MAX\(1,E8\),'Hari Libur 2026-2027'!\$A\$2:\$A\$\d+\),""\)$/);

    // t2 depends on t1 (FS) -> cascades from D8 skipping 2026-04-03 holiday
    const t2Start = gantt.getCell("C9").value as { formula?: string };
    assert.match(t2Start.formula || "", /^WORKDAY\(D8,1,'Hari Libur 2026-2027'!\$A\$2:\$A\$\d+\)$/);

    // t3 has no explicit deps -> sequential cascade from D9
    const t3Start = gantt.getCell("C10").value as { formula?: string };
    assert.match(t3Start.formula || "", /^WORKDAY\(D9,1,'Hari Libur 2026-2027'!\$A\$2:\$A\$\d+\)$/);

    // Workday-only data validation on Start Date cells
    const t1Val = gantt.getCell("C8").dataValidation;
    assert.equal(t1Val?.type, "custom");
    assert.match(t1Val?.formulae?.[0] || "", /^NETWORKDAYS\(C8,C8,'Hari Libur 2026-2027'!\$A\$2:\$A\$\d+\)=1$/);

    // 3. Valid .xlsx binary buffer + OOXML smoke check + round-trip reload
    const buf = await wb.xlsx.writeBuffer();
    assert.ok(buf.byteLength > 5000, "produces valid non-empty xlsx buffer");

    // Inspect raw OOXML inside the .xlsx archive
    const zip = await JSZip.loadAsync(buf);
    const workbookXml = await zip.file("xl/workbook.xml")!.async("string");
    assert.match(workbookXml, /fullCalcOnLoad="1"/, "enables fullCalcOnLoad in workbook.xml");

    const stylesXml = await zip.file("xl/styles.xml")!.async("string");
    assert.match(stylesXml, /<dxfs count="[1-9]\d*">/, "contains dxf styles for conditional formatting");
    assert.match(stylesXml, /FF16A34A/, "contains green bar fill in dxf");
    assert.match(stylesXml, /FFF59E0B/, "contains gold milestone fill in dxf");

    const ganttXml = await zip.file("xl/worksheets/sheet2.xml")!.async("string");
    assert.match(ganttXml, /<conditionalFormatting sqref="[A-Z]+7:[A-Z]+10">/, "contains Gantt conditionalFormatting range");
    assert.match(ganttXml, /<dataValidations/, "contains workday dataValidations");
    assert.match(ganttXml, /NETWORKDAYS\(C8,C8,&apos;Hari Libur 2026-2027&apos;!\$A\$2:\$A\$\d+\)=1/, "contains workday validation formula");
    assert.match(ganttXml, /WORKDAY\(D8,1,&apos;Hari Libur 2026-2027&apos;!\$A\$2:\$A\$\d+\)/, "contains FS cascade formula");

    const tableXml = await zip.file("xl/tables/table1.xml")?.async("string");
    assert.ok(tableXml && tableXml.includes('name="TimelineTasks"'), "contains native Excel Table XML");

    // Round-trip reload with ExcelJS to confirm archive integrity
    const reloaded = new ExcelJS.Workbook();
    await reloaded.xlsx.load(buf);
    assert.equal(reloaded.worksheets.length, 3, "reloads all 3 sheets cleanly");
  });
});
