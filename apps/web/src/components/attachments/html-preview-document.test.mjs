import { describe, expect, test } from "bun:test";
import {
  getHtmlPreviewFragment,
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_FRAME_CSP,
  HTML_PREVIEW_SANDBOX,
  serializeHtmlPreviewScriptValue,
} from "./html-preview-document.ts";

describe("HTML preview navigation policy", () => {
  test("preserves in-document chapter links, including Unicode fragments", () => {
    for (const fragment of ["#", "#lesson-48", "#第48讲", "#https://example.com"]) {
      expect(getHtmlPreviewFragment(fragment)).toBe(fragment);
      expect(getHtmlPreviewFragment(` ${fragment} `)).toBe(fragment);
    }
  });

  test("rejects document navigation and control-character obfuscation", () => {
    for (const href of [
      null, "", " ", "https://example.com/#lesson", "//example.com/#lesson",
      "/api/v1/resources/res_1/blob#lesson", "./course.html#lesson", "?page=2#lesson",
      "javascript:alert(1)", " JavaScript:alert(1) ", "data:text/html,hello",
      "blob:https://example.com/123", "mailto:user@example.com", "%23lesson",
      "\n#lesson", "#lesson\t", "#lesson\u0000",
    ]) {
      expect(getHtmlPreviewFragment(href)).toBeNull();
    }
  });
});

describe("HTML preview isolation policy", () => {
  const directives = new Map(HTML_PREVIEW_CSP.split(";").map((part) => {
    const [name, ...sources] = part.trim().split(/\s+/);
    return [name, sources];
  }));

  test("keeps script execution as the only sandbox privilege", () => {
    const privileges = HTML_PREVIEW_SANDBOX.trim().split(/\s+/);
    expect(privileges).toContain("allow-scripts");
    expect(privileges.filter((privilege) => privilege !== "allow-scripts")).toEqual([]);
  });

  test("denies connections, nested documents, submissions and base URL changes", () => {
    for (const directive of ["default-src", "connect-src", "frame-src", "object-src", "base-uri", "form-action"]) {
      expect(directives.get(directive)).toEqual(["'none'"]);
    }
  });

  test("allows inline code and local image/font data without network or eval sources", () => {
    expect(directives.get("script-src")).toContain("'unsafe-inline'");
    expect(directives.get("style-src")).toContain("'unsafe-inline'");
    expect(directives.get("img-src")).toContain("data:");
    expect(directives.get("img-src")).toContain("blob:");
    expect(directives.get("font-src")).toContain("data:");
    for (const [directive, sources] of directives) {
      for (const source of sources) {
        expect(["'none'", "'unsafe-inline'", "data:", "blob:"]).toContain(source);
        if (source === "'unsafe-inline'") expect(["script-src", "style-src"]).toContain(directive);
        if (source === "data:") expect(["img-src", "font-src"]).toContain(directive);
        if (source === "blob:") expect(directive).toBe("img-src");
      }
    }
  });
});

describe("HTML preview outer frame policy", () => {
  const directives = new Map(HTML_PREVIEW_FRAME_CSP.split(";").map((part) => {
    const [name, ...sources] = part.trim().split(/\s+/);
    return [name, sources];
  }));

  test("only permits Blob frame destinations while denying other network capabilities", () => {
    expect(directives.get("frame-src")).toEqual(["blob:"]);
    for (const directive of ["default-src", "connect-src", "object-src", "base-uri", "form-action"]) {
      expect(directives.get(directive)).toEqual(["'none'"]);
    }
    expect(directives.get("script-src")).toEqual(["'unsafe-inline'"]);
    expect(directives.get("style-src")).toEqual(["'unsafe-inline'"]);
    expect(directives.get("img-src")).toEqual(["data:", "blob:"]);
  });
});

describe("HTML preview script data serialization", () => {
  test("keeps hostile HTML and labels as JSON data without raw script delimiters", () => {
    for (const value of [
      "</script><script>globalThis.escaped = true</script>",
      '</ScRiPt ><img src="https://preview-test.invalid/escape">',
      '<!--<script>const lesson = "第48讲";</script>-->',
      '\"</script><iframe title="课程">',
      "before\u2028middle\u2029after",
    ]) {
      const encoded = serializeHtmlPreviewScriptValue(value);
      expect(JSON.parse(encoded)).toBe(value);
      expect(encoded).not.toMatch(/[<\u2028\u2029]/);
    }
  });

  test("preserves Unicode, CSS, JavaScript and literal backslash escapes", () => {
    for (const value of [
      "",
      '<html lang="zh-CN"><style>body::before{content:"<课程>"}</style><script>const total = 48; const match = total < 50;</script></html>',
      "第48讲：搜索与折叠 🔍\n\t\"quoted\" \\ path",
      "literal \\u003c/script\\u003e \\u2028 \\u2029",
    ]) {
      expect(JSON.parse(serializeHtmlPreviewScriptValue(value))).toBe(value);
    }
  });
});
