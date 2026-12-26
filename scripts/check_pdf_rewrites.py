"""Independent PDF reader for the synthetic SDK rewrite outputs (#1149)."""

import base64
import io
import json
import sys

import pikepdf


def inspect(encoded):
    raw = base64.b64decode(encoded, validate=True)
    with pikepdf.open(io.BytesIO(raw), attempt_recovery=False) as pdf:
        count = len(pdf.pages)
        if count != 2 or pdf.Root.Pages.Count != count:
            return count, False
        for page, title in zip(pdf.pages, ("First edition", "Final review")):
            if list(page.MediaBox) != [0, 0, 540, 360]:
                return count, False
            if page.Resources.Font.F1.Type != pikepdf.Name.Font:
                return count, False
            texts = [
                str(operands[0])
                for operands, operator in pikepdf.parse_content_stream(page)
                if str(operator) == "Tj"
            ]
            if title not in texts:
                return count, False
        return count, not pdf.check_pdf_syntax() and not pdf.get_warnings()


def main():
    results = {}
    for operation, data in json.load(sys.stdin).items():
        try:
            count, passed = inspect(data)
        except (pikepdf.PdfError, AttributeError, KeyError):
            count, passed = None, False
        results[operation] = {"pages": count, "passed": passed}
    print(json.dumps(results))
    if len(results) != 9 or not all(item["passed"] for item in results.values()):
        sys.exit(1)


if __name__ == "__main__":
    main()
