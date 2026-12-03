import ExcelJS from "exceljs";
import { translate } from "@/constants/i18n";
import { fmtISO, formatRangeLabel } from "@/engine/calendar";
import { buildTimelineModel, type TaskItem } from "@/engine/layoutModel";
import type { LangCode, ProjectData, StatusKey } from "@/types/timeline";

export interface XlsxExportOptions {
  lang: LangCode;
  showDuration: boolean;
  showStatus: boolean;
  showOwner: boolean;
  showDeps: boolean;
  pageIds: number[];
}

const STATUS_STYLE: Record<
  StatusKey,
  { fill: string; text: string; bar: string }
> = {
  done: { fill: "DCFCE7", text: "166534", bar: "16A34A" },
  inprogress: { fill: "DBEAFE", text: "1E40AF", bar: "2563EB" },
  atrisk: { fill: "FEE2E2", text: "991B1B", bar: "DC2626" },
  notstarted: { fill: "F3F4F6", text: "374151", bar: "94A3B8" },
};

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFE2E8F0" } },
  bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
  left: { style: "thin", color: { argb: "FFE2E8F0" } },
  right: { style: "thin", color: { argb: "FFE2E8F0" } },
};

function uniqueSheetName(raw: string, used: Set<string>): string {
  const cleaned = (raw || "Timeline")
    .replace(/[\\/*?:[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 31) || "Timeline";

  if (!used.has(cleaned)) {
    used.add(cleaned);
    return cleaned;
  }
  for (let i = 2; i < 100; i++) {
    const suffix = ` (${i})`;
    const candidate = `${cleaned.slice(0, 31 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
  return `Sheet_${used.size + 1}`;
}

function colCoveredRange(
  u0: number | undefined,
  u1: number | undefined,
  totalCols: number
): [number, number] | null {
  if (u0 == null || u1 == null || totalCols <= 0) return null;
  const start = Math.max(0, Math.min(totalCols - 1, Math.floor(u0)));
  const end = Math.max(start, Math.min(totalCols - 1, Math.ceil(u1) - 1));
  return [start, end];
}

function formatDeps(
  item: TaskItem,
  byIdName: Map<string, string>
): string {
  return (item.row.deps || [])
    .map((d) => `[${d.type}] ${byIdName.get(d.id) || d.id}`)
    .join("; ");
}

/**
 * Exports selected pages to a formatted Excel (.xlsx) workbook with:
 * 1) A visual Gantt timeline table sheet per selected page (merged month headers,
 *    colored bar cells, milestones, status badges, and frozen panes).
 * 2) A native Excel Table sheet ("Data Tabel" / "Task Table") for filtering/pivoting.
 */
export async function exportProjectToXlsx(
  project: ProjectData,
  opts: XlsxExportOptions,
  fileName = "timeline.xlsx"
): Promise<void> {
  const { lang, showDuration, showStatus, showOwner, showDeps, pageIds } = opts;
  const targetPages = project.pages.filter((p) => pageIds.includes(p.id));
  const pages = targetPages.length > 0 ? targetPages : project.pages;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Timeline Builder Online";
  workbook.created = new Date();

  const usedNames = new Set<string>();
  const allTableRows: (string | number)[][] = [];

  for (const page of pages) {
    const model = buildTimelineModel(page, project.mode, lang);
    const byIdName = new Map(page.rows.map((r) => [r.id, r.name]));
    const sheetName = uniqueSheetName(page.name || page.title, usedNames);
    const ws = workbook.addWorksheet(sheetName, {
      views: [{ showGridLines: true }],
    });

    // Build metadata column definitions
    const metaCols: { key: string; header: string; width: number }[] = [
      { key: "task", header: lang === "en" ? "Group / Task" : "Grup / Task", width: 34 },
    ];
    if (showOwner) {
      metaCols.push({ key: "owner", header: "PIC", width: 16 });
    }
    metaCols.push(
      { key: "start", header: lang === "en" ? "Start" : "Mulai", width: 12 },
      { key: "end", header: lang === "en" ? "End" : "Selesai", width: 12 }
    );
    if (showDuration) {
      metaCols.push({
        key: "hk",
        header: lang === "en" ? "WD" : "HK",
        width: 7,
      });
    }
    metaCols.push({
      key: "prog",
      header: "Progress",
      width: 10,
    });
    if (showStatus) {
      metaCols.push({ key: "status", header: "Status", width: 16 });
    }
    if (showDeps) {
      metaCols.push({
        key: "deps",
        header: lang === "en" ? "Dependencies" : "Dependensi",
        width: 22,
      });
    }

    const metaCount = metaCols.length;
    const totalCols = metaCount + model.cols.length;

    // Set column widths
    metaCols.forEach((c, idx) => {
      ws.getColumn(idx + 1).width = c.width;
    });
    for (let i = 0; i < model.cols.length; i++) {
      ws.getColumn(metaCount + i + 1).width =
        project.mode === "day" || project.mode === "3day" ? 4.5 : 5.2;
    }

    // Row 1: Title
    const titleText = page.title || project.name || "Timeline Project";
    const r1 = ws.getRow(1);
    r1.height = 24;
    r1.getCell(1).value = titleText;
    r1.getCell(1).font = {
      name: "Calibri",
      size: 14,
      bold: true,
      color: { argb: "FF7C2D12" },
    };
    if (totalCols > 1) {
      ws.mergeCells(1, 1, 1, Math.min(totalCols, metaCount + 4));
    }

    // Row 2: Subtitle + Target
    const subParts = [page.subtitle, page.tgt].filter(Boolean);
    const r2 = ws.getRow(2);
    r2.height = 18;
    r2.getCell(1).value =
      subParts.length > 0
        ? subParts.join("  •  ")
        : lang === "en"
          ? "Generated by Timeline Builder Online"
          : "Dibuat dengan Timeline Builder Online";
    r2.getCell(1).font = {
      name: "Calibri",
      size: 10,
      italic: true,
      color: { argb: "FF64748B" },
    };
    if (totalCols > 1) {
      ws.mergeCells(2, 1, 2, Math.min(totalCols, metaCount + 4));
    }

    // Row 4 & 5: Header rows
    const headerRowMonth = ws.getRow(4);
    const headerRowCol = ws.getRow(5);
    headerRowMonth.height = 20;
    headerRowCol.height = 20;

    metaCols.forEach((mc, idx) => {
      const colNum = idx + 1;
      const topCell = headerRowMonth.getCell(colNum);
      const botCell = headerRowCol.getCell(colNum);
      topCell.value = mc.header;
      ws.mergeCells(4, colNum, 5, colNum);
      for (const cell of [topCell, botCell]) {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF7C2D12" },
        };
        cell.font = {
          name: "Calibri",
          size: 10,
          bold: true,
          color: { argb: "FFFFFFFF" },
        };
        cell.alignment = {
          vertical: "middle",
          horizontal: idx === 0 ? "left" : "center",
        };
        cell.border = THIN_BORDER;
      }
    });

    // Month Group merged headers (Row 4)
    for (const mg of model.monthGroups) {
      const startCol = metaCount + mg.i0 + 1;
      const endCol = metaCount + mg.i0 + mg.n;
      const cell = headerRowMonth.getCell(startCol);
      cell.value = mg.label;
      if (endCol > startCol) {
        ws.mergeCells(4, startCol, 4, endCol);
      }
      for (let c = startCol; c <= endCol; c++) {
        const mc = headerRowMonth.getCell(c);
        mc.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FF9A3412" },
        };
        mc.font = {
          name: "Calibri",
          size: 9.5,
          bold: true,
          color: { argb: "FFFFFFFF" },
        };
        mc.alignment = { vertical: "middle", horizontal: "center" };
        mc.border = THIN_BORDER;
      }
    }

    // Sub-column headers (Row 5)
    const todayColIdx =
      model.tu != null ? Math.floor(model.tu) : -1;

    model.cols.forEach((col, i) => {
      const cell = headerRowCol.getCell(metaCount + i + 1);
      cell.value = col.label;
      const isToday = i === todayColIdx;
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: {
          argb: isToday
            ? "FFEA580C"
            : col.hasHoliday
              ? "FFFEE2E2"
              : col.off
                ? "FFE2E8F0"
                : "FFFFF7ED",
        },
      };
      cell.font = {
        name: "Calibri",
        size: 9,
        bold: true,
        color: { argb: isToday ? "FFFFFFFF" : "FF7C2D12" },
      };
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.border = THIN_BORDER;
    });

    // Freeze metadata columns and header rows
    ws.views = [
      {
        state: "frozen",
        xSplit: metaCount,
        ySplit: 5,
        showGridLines: true,
      },
    ];

    // Data rows starting at row 6
    let rowCursor = 6;
    for (const item of model.items) {
      const r = ws.getRow(rowCursor);
      r.height = item.kind === "group" ? 21 : 20;

      if (item.kind === "group") {
        const colValues: Record<string, string | number> = {
          task: item.row.name,
          owner: "",
          start: item.sd ? fmtISO(item.sd) : "",
          end: item.ed ? fmtISO(item.ed) : "",
          hk: "",
          prog: item.prog != null ? `${item.prog}%` : "",
          status: "",
          deps: "",
        };
        metaCols.forEach((mc, idx) => {
          const cell = r.getCell(idx + 1);
          cell.value = colValues[mc.key] ?? "";
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: "FFF1F5F9" },
          };
          cell.font = {
            name: "Calibri",
            size: 10,
            bold: true,
            color: { argb: "FF0F172A" },
          };
          cell.alignment = {
            vertical: "middle",
            horizontal: idx === 0 ? "left" : "center",
          };
          cell.border = THIN_BORDER;
        });

        const grpRange = colCoveredRange(item.u0, item.u1, model.cols.length);
        for (let i = 0; i < model.cols.length; i++) {
          const cell = r.getCell(metaCount + i + 1);
          const inRange = grpRange && i >= grpRange[0] && i <= grpRange[1];
          cell.fill = {
            type: "pattern",
            pattern: "solid",
            fgColor: { argb: inRange ? "FFCBD5E1" : "FFF1F5F9" },
          };
          cell.border = THIN_BORDER;
        }
      } else {
        const depsStr = formatDeps(item, byIdName);
        const statusLabel = translate(lang, `st.${item.st}.label`);
        const stStyle = STATUS_STYLE[item.st];
        const barArgb = `FF${stStyle.bar}`;

        const colValues: Record<string, string | number> = {
          task: `  ${item.ms ? "★ " : ""}${item.row.name}`,
          owner: item.row.owner || "",
          start: item.bd ? fmtISO(item.bd.sd) : "",
          end: item.bd ? fmtISO(item.bd.ed) : "",
          hk: item.hk,
          prog: `${item.prog}%`,
          status: statusLabel,
          deps: depsStr,
        };

        metaCols.forEach((mc, idx) => {
          const cell = r.getCell(idx + 1);
          cell.value = colValues[mc.key] ?? "";
          cell.border = THIN_BORDER;
          cell.alignment = {
            vertical: "middle",
            horizontal:
              mc.key === "task" || mc.key === "deps" ? "left" : "center",
          };

          if (mc.key === "status") {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: `FF${stStyle.fill}` },
            };
            cell.font = {
              name: "Calibri",
              size: 9.5,
              bold: true,
              color: { argb: `FF${stStyle.text}` },
            };
          } else {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFFFFFFF" },
            };
            cell.font = {
              name: "Calibri",
              size: 9.5,
              color: { argb: "FF1E293B" },
            };
          }
        });

        const taskRange = colCoveredRange(item.u0, item.u1, model.cols.length);
        for (let i = 0; i < model.cols.length; i++) {
          const col = model.cols[i];
          const cell = r.getCell(metaCount + i + 1);
          const inRange = taskRange && i >= taskRange[0] && i <= taskRange[1];

          if (inRange) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: item.ms ? "FFF59E0B" : barArgb },
            };
            if (item.ms && i === taskRange[0]) {
              cell.value = "★";
              cell.font = {
                name: "Calibri",
                size: 10,
                bold: true,
                color: { argb: "FFFFFFFF" },
              };
              cell.alignment = { vertical: "middle", horizontal: "center" };
            }
          } else if (col.hasHoliday) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFFEF2F2" },
            };
          } else if (col.off) {
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFF8FAFC" },
            };
          }
          cell.border = THIN_BORDER;
        }

        // Collect row for the consolidated Excel Table sheet
        allTableRows.push([
          page.name,
          item.group?.row.name || "",
          item.row.name,
          item.row.owner || "",
          item.bd ? formatRangeLabel(item.bd, lang) : "",
          item.bd ? fmtISO(item.bd.sd) : "",
          item.bd ? fmtISO(item.bd.ed) : "",
          item.hk,
          item.prog,
          statusLabel,
          item.ms ? (lang === "en" ? "Yes" : "Ya") : "",
          depsStr,
          item.baseBd ? fmtISO(item.baseBd.ed) : "",
        ]);
      }

      rowCursor++;
    }
  }

  // Consolidated native Excel Table sheet (for filtering / sorting / pivot)
  const tableSheetName = uniqueSheetName(
    lang === "en" ? "Task Table" : "Data Tabel",
    usedNames
  );
  const ts = workbook.addWorksheet(tableSheetName);
  const tableHeaders =
    lang === "en"
      ? [
          "Slide",
          "Group",
          "Task",
          "PIC",
          "Period",
          "Start Date",
          "End Date",
          "Duration (WD)",
          "Progress (%)",
          "Status",
          "Milestone",
          "Dependencies",
          "Baseline End",
        ]
      : [
          "Halaman",
          "Grup",
          "Task",
          "PIC",
          "Periode",
          "Tanggal Mulai",
          "Tanggal Selesai",
          "Durasi (HK)",
          "Progress (%)",
          "Status",
          "Milestone",
          "Dependensi",
          "Target Baseline",
        ];

  const tableWidths = [16, 22, 34, 16, 20, 14, 14, 13, 13, 16, 11, 24, 15];
  tableWidths.forEach((w, idx) => {
    ts.getColumn(idx + 1).width = w;
  });

  if (allTableRows.length > 0) {
    ts.addTable({
      name: "TimelineTasks",
      ref: "A1",
      headerRow: true,
      totalsRow: false,
      style: {
        theme: "TableStyleMedium2",
        showRowStripes: true,
      },
      columns: tableHeaders.map((name) => ({ name, filterButton: true })),
      rows: allTableRows,
    });
  } else {
    const hdr = ts.addRow(tableHeaders);
    hdr.font = { bold: true };
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
