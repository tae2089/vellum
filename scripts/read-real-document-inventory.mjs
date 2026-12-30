import { officeRegressionCases } from "../tests/hosts/real-documents/office-cases.ts";
import { pdfRegressionCases } from "../tests/hosts/real-documents/pdf-cases.ts";

const pdfIds = pdfRegressionCases.map(({ id }) => id);
const officeIds = officeRegressionCases.map(({ id }) => id);
console.log(JSON.stringify(pdfIds.length && officeIds.length ? [...pdfIds, ...officeIds] : []));
