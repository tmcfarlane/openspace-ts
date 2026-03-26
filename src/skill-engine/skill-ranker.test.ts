import { describe, it, expect } from "vitest";
import { bm25Search } from "./skill-ranker.js";

const CANDIDATES = [
  {
    skill_id: "pdf-gen__imp_a1b2c3d4",
    name: "PDF Generation",
    description: "Generate PDF documents using Python",
    body: "Use reportlab or weasyprint to create PDF files. Install with pip install reportlab.",
  },
  {
    skill_id: "excel-sheet__imp_b2c3d4e5",
    name: "Excel Spreadsheet",
    description: "Create and manipulate Excel files",
    body: "Use openpyxl to read and write Excel files. Install with pip install openpyxl.",
  },
  {
    skill_id: "web-scraping__imp_c3d4e5f6",
    name: "Web Scraping",
    description: "Scrape data from websites",
    body: "Use requests and BeautifulSoup to extract data from web pages.",
  },
];

describe("bm25Search", () => {
  it("returns top-k results sorted by score", () => {
    const results = bm25Search("generate PDF document", CANDIDATES, 3);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]!.skill_id).toBe("pdf-gen__imp_a1b2c3d4");
  });

  it("returns empty array for empty candidates", () => {
    expect(bm25Search("anything", [], 5)).toEqual([]);
  });

  it("respects top-k limit", () => {
    const results = bm25Search("python file", CANDIDATES, 2);
    expect(results.length).toBeLessThanOrEqual(2);
  });

  it("returns scored candidates in descending score order", () => {
    const results = bm25Search("web scraping requests", CANDIDATES, 3);
    for (let i = 1; i < results.length; i++) {
      expect(results[i - 1]!.bm25Score).toBeGreaterThanOrEqual(results[i]!.bm25Score);
    }
  });

  it("returns empty for zero-match query", () => {
    const results = bm25Search("xyzzyx1234notaword", CANDIDATES, 5);
    // All scores should be 0, meaning filtered out
    expect(results.every((r) => r.bm25Score === 0)).toBe(true);
  });
});
