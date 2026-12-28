/*
 * What people start on in the professions behind this game: the 10th percentile of May 2025, so a tenth of the people in
 * each of them earn less. The U.S. Bureau of Labor Statistics "does not collect data on starting salaries"
 * (bls.gov/ooh/about/OOH-FAQs.htm), but tells newcomers to expect pay near the 10th or the 25th percentile: PAY_SOURCE.
 */

export type RoleId = "inspector" | "drafter" | "interior-designer" | "architect";

export interface Role {
  name: string;
  /** Dollars a year for someone new, and in the middle of the profession. */
  starting: number;
  median: number;
  source: string;
}

export const ROLES: Readonly<Record<RoleId, Role>> = {
  inspector: {
    name: "Building inspector",
    starting: 47_140,
    median: 74_690,
    source: "https://www.bls.gov/ooh/construction-and-extraction/construction-and-building-inspectors.htm",
  },
  drafter: {
    name: "Drafter",
    starting: 46_700,
    median: 68_090,
    source: "https://www.bls.gov/ooh/architecture-and-engineering/drafters.htm",
  },
  "interior-designer": {
    name: "Interior designer",
    starting: 41_420,
    median: 67_190,
    source: "https://www.bls.gov/ooh/arts-and-design/interior-designers.htm",
  },
  architect: {
    name: "Architect",
    starting: 62_300,
    median: 99_280,
    source: "https://www.bls.gov/ooh/architecture-and-engineering/architects.htm",
  },
};

export const PAY_SOURCE = "https://www.bls.gov/oes/earnings.htm";

/** What a job pays: one month of the starting salary, in whole dollars. */
export function payOf(role: RoleId): number {
  return Math.round(ROLES[role].starting / 12);
}

/** "a building inspector", "an architect" */
export function someone(role: RoleId): string {
  const { name } = ROLES[role];
  return `${/^[AEIOU]/.test(name) ? "an" : "a"} ${name.toLowerCase()}`;
}

/** "$3,928" */
export function dollars(amount: number): string {
  return `$${amount.toLocaleString("en-US")}`;
}
