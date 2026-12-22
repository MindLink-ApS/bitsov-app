/**
 * Today's offenders, at their current word counts (English unless noted).
 * This list may only shrink: a listed line may get shorter, never longer; when
 * it fits its budget, remove it here. A new line over budget fails the test.
 */
export const OVER_BUDGET: Record<string, number> = {
  approvalRefusalUnknown: 14,
  chatPaymentUnknownDontPayAgain: 17,
  dialFailedNothingPaid: 21,
  doorRefusedTryAgainAsk: 14,
  obAddDeviceHint: 16,
  obApprovalSetupFailed: 12,
  obBetaUnknown: 15,
  obCancelRequestFailed: 12,
  obCouldNotPair: 9,
  obCreateIdentityHint: 15,
  obFundStartFailed: 15,
  obFundStateFailed: 17,
  obHomeComputerHint: 34,
  obLocalTrustShort: 25,
  obMacNodeHint: 20,
  obMacOnlyHint: 14,
  obOlderBoxShort: 14,
  obOwnerRestoreHint: 17,
  obOwnerRestoreNote: 24,
  obRefusedHow: 30,
  obRefusedHowPaste: 30,
  obRefusedLine: 25,
  obRestoreFailed: 25,
  obRestoreHint: 20,
  obScanFailed: 18,
  obSwitchNodeHint: 13,
  obUnlockFailed: 9,
  obUnlockPasswordFailed: 10,
  obWatchSaveFailed: 13,
  roomRefused: 10,
  roomReviewHint: 21,
  starterRefusedDailyCap: 10,
  starterRefusedNetwork: 10,
  starterRefusedNoFunds: 9,
  uiCameraOffNote: 14,
  uiFirstContactRefusedAtThisTotal: 15,
  uiIncomingVideoCameraNote: 20,
  uiMicOffNote: 13,
  uiPaymentOfFailedNoAmountOrRoutingFee: 11,
  uiPaymentOutcomeUnknownCheckPendingResultBeforePaying: 10,
  uiPaymentOutcomeUnknownCheckPendingResultBeforePaying169: 9,
  uiRecoveryCouldNotStartStillWaitingForThe: 16,
  weeklyAskOtherHint: 14,
  weeklyAskSelfHint: 15,
};

/** Danish lines more than 30 % longer than English, at their current Danish counts. */
export const DANISH_LONGER: Record<string, number> = {
  chatRoomsUnavailable: 7,
  extraAcrossAllMembers: 7,
  notificationMute: 7,
  obApprovalLapsed: 9,
  obImportUnavailable: 8,
  obJoiningAnotherDevice: 7,
  obLocalSecurityLimit: 9,
  obMatchBoxPage: 8,
  obPasswordSaved: 12,
  obPreviewUnavailable: 10,
  obRememberedBefore: 10,
  obTrustSaveFailed: 7,
  obUseOwnerDevice: 20,
  uiApproveAgainToKeepSending: 8,
  uiPriceUnavailableFirstContactQuoteUnavailable: 9,
  uiYourDailyApprovalEnded: 7,
  undeliveredStopBody: 13,
};

/** Screens over 25 visible words (outside Details), at their current counts. */
export const SCREENS_OVER: Record<string, number> = {
  addDeviceTicket: 82,
  firstScreen: 80,
  trustPage: 29,
};
