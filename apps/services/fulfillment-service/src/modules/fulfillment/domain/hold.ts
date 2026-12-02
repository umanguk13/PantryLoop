export function isHeld(
  openIncidentCount: number,
  donationPaused: boolean,
): boolean {
  return openIncidentCount > 0 || donationPaused;
}

export const recalculateHold = isHeld;
