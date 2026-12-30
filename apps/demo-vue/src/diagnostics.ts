import { type VellumDiagnosticSummary, type VellumLocale, VellumViewer } from "@vellum-sdk/vue";
import { defineComponent, h, type PropType, ref, shallowRef } from "vue";
import "../../diagnostics.css";

const DiagnosticPane = defineComponent({
  props: { locale: { type: String as PropType<VellumLocale>, required: true } },
  setup(props) {
    const count = ref(0);
    const summary = shallowRef<VellumDiagnosticSummary>();
    const onDiagnostic = ({ detail: next }: CustomEvent<VellumDiagnosticSummary>) => {
      count.value++;
      summary.value = next;
    };

    return () => {
      const { locale } = props;
      const ko = locale === "ko";
      return h(
        "section",
        { "data-locale": locale, lang: locale, "aria-labelledby": `title-${locale}` },
        [
          h("header", [
            h("span", { class: "language" }, ko ? "한국어" : "English"),
            h("h2", { id: `title-${locale}` }, ko ? "Vue 진단 요약" : "Vue diagnostics"),
            h("span", { class: "total" }, ko ? `누적 ${count.value}건` : `Total ${count.value}`),
            h(
              "output",
              {
                "aria-label": ko ? "최근 진단 요약" : "Latest diagnostic summary",
                "data-count": count.value,
                "data-empty": ko ? "아직 진단 내역이 없습니다." : "No diagnostics yet.",
              },
              summary.value ? JSON.stringify(summary.value) : "",
            ),
          ]),
          h(VellumViewer, { locale, assetsPath: "/vellum-assets", onDiagnostic }),
        ],
      );
    };
  },
});

export const Diagnostics = defineComponent({
  setup: () => () =>
    h("main", { class: "vellum-diagnostics" }, [
      h(DiagnosticPane, { locale: "ko" }),
      h(DiagnosticPane, { locale: "en" }),
    ]),
});
