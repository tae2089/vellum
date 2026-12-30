import type { VellumErrorCode } from "./errors.js";
import { type ControlUiMessages, controlEnUi, controlKoUi } from "./i18n-controls.js";
import { type EditUiMessages, editsEnUi, editsKoUi } from "./i18n-edits.js";
import { enMessages as baseEnMessages } from "./i18n-en.js";
import type { FormBuilderUiMessages } from "./i18n-form-builder.js";
import {
  type HwpEncryptionUiMessages,
  hwpEncryptionEnUi,
  hwpEncryptionKoUi,
} from "./i18n-hwp-encryption.js";
import { type ImageUiMessages, imageEnUi, imageKoUi, imageKoWarnings } from "./i18n-image.js";
import { koMessages as baseKoMessages } from "./i18n-ko.js";
import {
  type MeasurementUiMessages,
  measurementEnUi,
  measurementKoUi,
} from "./i18n-measurement.js";
import { type MergeUiMessages, mergeEnUi, mergeKoUi } from "./i18n-merge.js";
import { type PrintBundleUiMessages, printEnUi, printKoUi } from "./i18n-print.js";
import {
  type SignatureReviewUiMessages,
  signatureReviewEnUi,
  signatureReviewKoUi,
} from "./i18n-signature-review.js";
import type { SignerWorkflowUiMessages } from "./i18n-signer-workflow.js";
import { type PanelsUiMessages, panelsEnUi, panelsKoUi } from "./i18n-ui-panels.js";

export type { HwpEncryptionUiMessages } from "./i18n-hwp-encryption.js";
export type { ImageUiMessages } from "./i18n-image.js";
export type { MeasurementUiMessages } from "./i18n-measurement.js";
export type { SignatureReviewUiMessages } from "./i18n-signature-review.js";
export { signatureReviewEnUi, signatureReviewKoUi } from "./i18n-signature-review.js";
export const enMessages: VellumMessages = {
  ...baseEnMessages,
  ui: {
    ...baseEnMessages.ui,
    ...hwpEncryptionEnUi,
    ...imageEnUi,
    ...measurementEnUi,
    ...mergeEnUi,
    ...controlEnUi,
    ...editsEnUi,
    ...signatureReviewEnUi,
    ...panelsEnUi,
    ...printEnUi,
  },
};
export const koMessages: VellumMessages = {
  ...baseKoMessages,
  ui: {
    ...baseKoMessages.ui,
    ...hwpEncryptionKoUi,
    ...imageKoUi,
    ...measurementKoUi,
    ...mergeKoUi,
    ...controlKoUi,
    ...editsKoUi,
    ...signatureReviewKoUi,
    ...panelsKoUi,
    ...printKoUi,
    documentWarningMessages: {
      ...baseKoMessages.ui.documentWarningMessages,
      ...imageKoWarnings,
    },
  },
};
export type VellumLocale = "ko" | "en";

export interface VellumUiMessages
  extends FormBuilderUiMessages,
    SignerWorkflowUiMessages,
    HwpEncryptionUiMessages,
    ImageUiMessages,
    MeasurementUiMessages,
    MergeUiMessages,
    ControlUiMessages,
    EditUiMessages,
    SignatureReviewUiMessages,
    PanelsUiMessages,
    PrintBundleUiMessages {
  openFile: string;
  hidePanel: string;
  showPanel: string;
  prev: string;
  next: string;
  fitWidth: string;
  rotate: string;
  print: string;
  genericPrintTitle: string;
  dark: string;
  light: string;
  page: string;
  pages: string;
  outline: string;
  noOutline: string;
  loadingDocument: string;
  emptyHint: string;
  openFileFailed: string;
  errorPrefix: string;
  incompleteDicomPixels?: string;
  emptyFile: string;
  fileReadCancelled: string;
  fileTooLarge: string;
  reconnectEditsLost: string;
  search: string;
  searchPlaceholder: string;
  noResults: string;
  close: string;
  select: string;
  highlight: string;
  rectangle: string;
  ink: string;
  note: string;
  undo: string;
  redo: string;
  exportXfdf: string;
  importXfdf: string;
  editAnnotation: string;
  saveAnnotationEdit: string;
  moveAnnotation: string;
  moveAnnotationHint: string;
  annotationTextRequired: string;
  annotationEditFailed: string;
  deleteAnnotation: string;
  clearAnnotations: string;
  notePlaceholder: string;
  deletePage: string;
  rotatePage: string;
  movePageUp: string;
  movePageDown: string;
  mergePdf: string;
  savePdf: string;
  signedSaveConfirm: string;
  signature: string;
  clearSignature: string;
  applySignature: string;
  uploadSignatureImage: string;
  drawSignatureHint: string;
  redact: string;
  applyRedactions: string;
  redacting: string;
  passwordRequired: string;
  passwordPrompt: string;
  passwordPlaceholder: string;
  incorrectPassword: string;
  unlock: string;
  cancel: string;
  downloading: string;
  underline: string;
  strikeOut: string;
  freeText: string;
  freeTextPlaceholder: string;
  flattenPdf: string;
  fitPage: string;
  viewContinuous: string;
  viewSingle: string;
  viewFacing: string;
  extractPage: string;
  redactAllMatches: string;
  noMatchesRedacted: string;
  wholeWord: string;
  regex: string;
  signatureValid: string;
  signatureUnverified: string;
  signatureModified: string;
  signatureInvalid: string;
  signatureRevoked: string;
  signatureDetails: string;
  signatureChain: string;
  signatureRevocation: string;
  signatureTimestamp: string;
  signedDigest: string;
  coversWholeDoc: string;
  encryptionAlgorithm: string;
  algAes256: string;
  algAes128: string;
  algRc4128: string;
  comments: string;
  allTypes: string;
  arrow: string;
  cloud: string;
  polygon: string;
  callout: string;
  unsavedFile: string;
  unsavedBothPanes: string;
  unsavedTab: string;
  discardTab: string;
  reviewTab: string;
  discardFile: string;
  detachedReply: string;
  reviewStatus: string;
  pageAnnouncement: string;
  allStatuses: string;
  statusAccepted: string;
  statusRejected: string;
  statusCompleted: string;
  statusNone: string;
  replyPlaceholder: string;
  addReply: string;
  noAnnotations: string;
  stamp: string;
  watermark: string;
  stampApproved: string;
  stampConfidential: string;
  stampDraft: string;
  stampReviewed: string;
  readOnlyMode: string;
  authorRestricted: string;
  filterAuthorPlaceholder: string;
  filterAliasPlaceholder: string;
  maskAuthors: string;
  maskAuthorsHint: string;
  aliasReviewer: string;
  aliasAnonymous: string;
  toolsHub: string;
  toolLayers: string;
  toolAttachments: string;
  toolMeasurements: string;
  toolDiff: string;
  toolSecurity: string;
  toolHwpEdit: string;
  formBuilderTitle: string;
  addField: string;
  fieldName: string;
  fieldValue: string;
  fieldOptions: string;
  fieldRequired: string;
  fieldReadOnly: string;
  deleteField: string;
  xfaReadOnlyNotice: string;
  docxEditorTitle: string;
  docxEditorSave: string;
  docxEditorCancel: string;
  docxEditorParagraph: string;
  a11yStatusRegion: string;
  a11yDialogEscapeHint: string;
  layersTitle: string;
  layerCountLimit: string;
  hiddenLayersNotice: string;
  noLayers: string;
  showAll: string;
  hideAll: string;
  attachmentsTitle: string;
  attachmentCountLimit: string;
  attachmentReadFailed: string;
  attachmentReaderStopped: string;
  attachmentStoredSize: string;
  noAttachments: string;
  download: string;
  encryptTitle: string;
  encryptSave: string;
  encryptPdfOnly: string;
  encryptPasswordRequired: string;
  encryptSaveSuccess: string;
  encryptSaveFailed: string;
  encryptFormLabel: string;
  userPasswordLabel: string;
  ownerPasswordLabel: string;
  allowPrint: string;
  allowCopy: string;
  allowModify: string;
  allowAnnotate: string;
  measurementNotConfigured: string;
  diffNotConfigured: string;
  diffSideBySide: string;
  diffOverlay: string;
  diffHeatmap: string;
  zoomIn: string;
  zoomOut: string;
  viewModeLabel: string;
  documentToolbar: string;
  /** Map canonical SDK warnings to localized display text. */
  documentWarningMessages?: Readonly<Record<string, string>>;
  documentWarningsTitle: string;
  documentWarningsShow: string;
  documentWarningsHide: string;
  snapEndpoint: string;
  snapMidpoint: string;
  snapIntersection: string;
  batesNumbering: string;
  reflowPreviewLines: string;
  xfaSaveDatasets: string;
  xfaEditableNotice: string;
  activeCollaborators: string;
  mediaTimecodeReview: string;
  highContrast: string;
  rtlLayout: string;
  model3dPreview: string;
  piiAutoDetect: string;
  sanitizeDocument: string;
  trackChanges: string;
  acceptChange: string;
  rejectChange: string;
  wordComments: string;
  cinePlay: string;
  cinePause: string;
  cineFps: string;
  captureFrame: string;
  keyboardShortcuts: string;
  addTimecodeNote: string;
  mediaPlay: string;
  regexLimitExceeded: string;
  signatureWeakKey: string;
  signatureRevocationNotChecked: string;
  signatureRevocationUnknown: string;
  pendingRedactionTitle: string;
  pendingRedactionMessage: string;
  pendingRedactionContinue: string;
  pendingRedactionApply: string;
  pendingRedactionKeep: string;
  redactionExportStopped: string;
  confirmAttachmentDownload: string;
  unsavedRedactionsWarning: string;
  confirmPasswordLabel: string;
  passwordMismatchError: string;
  passwordTooShortError: string;
  deletePageConfirmTitle: string;
  /** {page} is the one-based page number shown in the viewer. */
  deletePageConfirmMessage: string;
  bulkReviewConfirmTitle: string;
  bulkAcceptChangesConfirmMessage: string;
  bulkRejectChangesConfirmMessage: string;
  bulkRedactionConfirmTitle: string;
  /** {count} is the number of matches and {pages} is the number of affected pages. */
  bulkRedactionConfirmMessage: string;
  xfdfFilterExportConfirmTitle: string;
  /** {scope}, {visibleCount}, {visibleReplies}, {exportCount}, and {exportReplies} contain no author or body text. */
  xfdfFilterExportConfirmMessage: string;
  xfdfExportScopeAll: string;
  xfdfExportScopeSelected: string;
  confirmAction: string;
  annotationLimitExceeded: string;
  sigYes: string;
  sigNo: string;
  sigBytes: string;
  sigSigner: string;
  sigUnverifiedSigner: string;
  sigIssuer: string;
  sigUnknown: string;
  acceptAllChanges: string;
  rejectAllChanges: string;
  changeInsertBadge: string;
  changeDeleteBadge: string;
  cineFrameLabel: string;
  workspaceAddTab: string;
  workspaceSplitView: string;
  workspacePrimary: string;
  workspaceSecondary: string;
  workspaceSecondaryEdits: string;
  workspaceTabsLabel: string;
  workspaceSecondaryTabLabel: string;
  workspaceDefaultTab: string;
  workspaceCloseTab: string;
  workspaceSaveFailed: string;
  workspaceAnnotationsFailed: string;
  workspaceRestoreIncomplete: string;
  workspaceSourceFailed: string;
  contentEditOverlayLabel: string;
  contentEditTextLabel: string;
  contentEditApplyText: string;
  contentEditSingleLineNotice: string;
  contentEditImageLeft: string;
  contentEditImageTop: string;
  contentEditImageWidth: string;
  contentEditImageHeight: string;
  contentEditImageInvalid: string;
  contentEditApplyImage: string;
}

export interface VellumMessages {
  errors: Record<VellumErrorCode, string>;
  ui: VellumUiMessages;
}

const MESSAGE_BUNDLES: Record<VellumLocale, VellumMessages> = {
  ko: koMessages,
  en: enMessages,
};

export function getMessages(
  locale: VellumLocale = "en",
  overrides?: {
    errors?: Partial<Record<VellumErrorCode, string>>;
    ui?: Partial<VellumUiMessages>;
  },
): VellumMessages {
  const base = MESSAGE_BUNDLES[locale] ?? enMessages;
  if (!overrides) {
    return base;
  }
  return {
    errors: { ...base.errors, ...overrides.errors },
    ui: { ...base.ui, ...overrides.ui },
  };
}
export function formatErrorMessage(code: VellumErrorCode, locale: VellumLocale = "en"): string {
  const bundle = MESSAGE_BUNDLES[locale] ?? enMessages;
  return bundle.errors[code] ?? bundle.errors.UNKNOWN;
}
