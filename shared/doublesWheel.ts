// Equal odds. The four payouts and four fees offset at face value.
export const DOUBLES_WHEEL_OPTIONS = [
  { label: 'Busy Signal', amount: 0 },
  { label: 'Krembo Windfall', amount: 15 },
  { label: 'Bezeq Payphone', amount: -15 },
  { label: 'Midnight Laffa Rush', amount: 25 },
  { label: 'Video Rental Late Fee', amount: -25 },
  { label: 'Pog Jackpot', amount: 35 },
  { label: 'Missed Sherut', amount: -35 },
  { label: 'Prime-Time Ad Spot', amount: 45 },
  { label: 'Ayalon Gridlock', amount: -45 },
] as const;
