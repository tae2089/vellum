import { type VellumDiagnosticSummary, type VellumLocale, VellumViewer } from "@vellum-sdk/react";
import { useCallback, useState } from "react";
import "../../diagnostics.css";

function DiagnosticPane({ locale }: { locale: VellumLocale }) {
  const ko = locale === "ko";
  const [{ count, summary }, setLatest] = useState<{
    count: number;
    summary?: VellumDiagnosticSummary;
  }>({ count: 0 });
  const onDiagnostic = useCallback(({ detail: summary }: CustomEvent<VellumDiagnosticSummary>) => {
    setLatest(({ count }) => ({ count: count + 1, summary }));
  }, []);

  return (
    <section data-locale={locale} lang={locale} aria-labelledby={`title-${locale}`}>
      <header>
        <span className="language">{ko ? "한국어" : "English"}</span>
        <h2 id={`title-${locale}`}>{ko ? "React 진단 요약" : "React diagnostics"}</h2>
        <span className="total">{ko ? `누적 ${count}건` : `Total ${count}`}</span>
        <output
          aria-label={ko ? "최근 진단 요약" : "Latest diagnostic summary"}
          data-count={count}
          data-empty={ko ? "아직 진단 내역이 없습니다." : "No diagnostics yet."}
        >
          {summary ? JSON.stringify(summary) : ""}
        </output>
      </header>
      <VellumViewer locale={locale} assetsPath="/vellum-assets" onDiagnostic={onDiagnostic} />
    </section>
  );
}

export function Diagnostics() {
  return (
    <main className="vellum-diagnostics">
      <DiagnosticPane locale="ko" />
      <DiagnosticPane locale="en" />
    </main>
  );
}
