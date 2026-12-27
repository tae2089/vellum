export const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
export const fraction = (num: string, den: string, props = "") =>
  `<m:f>${props}<m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
export const math = (body: string) =>
  `<w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${body}</m:oMath></w:p>`;
