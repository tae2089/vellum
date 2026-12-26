"""Independent PDF reader for synthetic SDK rewrite outputs (#1149, #1163)."""

import base64
import io
import json
import sys

import pikepdf


def check_pages(pdf):
    if len(pdf.pages) != 2 or pdf.Root.Pages.Count != 2:
        return False
    for page, title in zip(pdf.pages, ("First edition", "Final review")):
        if list(page.MediaBox) != [0, 0, 540, 360]:
            return False
        if page.Resources.Font.F1.Type != pikepdf.Name.Font:
            return False
        texts = [
            str(operands[0])
            for operands, operator in pikepdf.parse_content_stream(page)
            if str(operator) == "Tj"
        ]
        if title not in texts:
            return False
    return True


def inspect(operation, encoded):
    result = {"pages": None, "passed": False, "title": "", "author": "", "ids": [], "info": ""}
    try:
        raw = base64.b64decode(encoded, validate=True)
        with pikepdf.open(io.BytesIO(raw), attempt_recovery=False) as pdf:
            result["pages"] = len(pdf.pages)
            # Reading pdf.docinfo can create a missing /Info dictionary.
            info = pdf.trailer.get("/Info")
            if info is not None:
                number, generation = info.objgen
                result["info"] = f"{number} {generation} R"
                result["title"] = str(info.get("/Title", ""))
                result["author"] = str(info.get("/Author", ""))
            result["ids"] = [bytes(value).hex().upper() for value in pdf.trailer.get("/ID", [])]
            if operation == "convertToPdfA3bWithAttachment":
                if pdf.attachments["note.txt"].get_file().read_bytes() != b"Review":
                    return result
            result["passed"] = check_pages(pdf) and not pdf.check_pdf_syntax() and not pdf.get_warnings()
    except Exception:
        # Report failures for all operations without printing document contents.
        result["passed"] = False
    return result


def main():
    results = {name: inspect(name, data) for name, data in json.load(sys.stdin).items()}
    original = results.get("original", {})
    valid_source = (
        original.get("passed")
        and original["title"] == "Project review"
        and original["author"] == "Vellum test"
        and original["info"] == "7 0 R"
        and len(original["ids"]) == 2
        and all(original["ids"])
    )
    for result in results.values():
        result["passed"] = bool(valid_source) and result["passed"] and all(
            result[key] == original[key] for key in ("title", "author", "ids", "info")
        )
    print(json.dumps(results))
    if len(results) != 10 or not all(item["passed"] for item in results.values()):
        sys.exit(1)


if __name__ == "__main__":
    main()
