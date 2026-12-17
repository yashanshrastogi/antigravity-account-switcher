import * as vscode from "vscode";

import {
    AntigravityQuotaSummaryBucket,
    AntigravityQuotaSummarySnapshot,
} from "./hub-auth-client";

const STORAGE_KEY =
    "boygr.antigravity.quotaSummary.v1";

export interface ManagedAccountUsageSnapshot
    extends AntigravityQuotaSummarySnapshot {
    email: string;
}

interface UsageSnapshotState {
    version: 1;

    accounts:
        Record<
            string,
            ManagedAccountUsageSnapshot
        >;
}

function normalizeEmail(
    email: string,
): string {
    return email
        .trim()
        .toLowerCase();
}

function emptyState():
    UsageSnapshotState {
    return {
        version: 1,
        accounts: {},
    };
}

export function getManagedAccountUsageSnapshots(
    context: vscode.ExtensionContext,
): Record<
    string,
    ManagedAccountUsageSnapshot
> {
    const state =
        context.globalState.get<UsageSnapshotState>(
            STORAGE_KEY,
        );

    if (
        !state ||
        state.version !== 1
    ) {
        return {};
    }

    return {
        ...state.accounts,
    };
}

export function getManagedAccountUsageSnapshot(
    context: vscode.ExtensionContext,
    email: string,
): ManagedAccountUsageSnapshot | undefined {
    return getManagedAccountUsageSnapshots(
        context,
    )[
        normalizeEmail(
            email,
        )
    ];
}

export async function saveManagedAccountUsageSnapshot(
    context: vscode.ExtensionContext,
    email: string,
    snapshot: AntigravityQuotaSummarySnapshot,
): Promise<ManagedAccountUsageSnapshot> {
    const normalized =
        normalizeEmail(
            email,
        );

    if (!normalized) {
        throw new Error(
            "Cannot save an Antigravity usage snapshot without an email.",
        );
    }

    const existing =
        context.globalState.get<UsageSnapshotState>(
            STORAGE_KEY,
        );

    const state =
        existing?.version === 1
            ? {
                  version: 1 as const,
                  accounts: {
                      ...existing.accounts,
                  },
              }
            : emptyState();

    const stored:
        ManagedAccountUsageSnapshot = {
        email:
            normalized,

        fetchedAt:
            snapshot.fetchedAt,

        description:
            snapshot.description,

        buckets:
            snapshot.buckets.map(
                bucket => ({
                    ...bucket,
                }),
            ),

        groups:
            snapshot.groups.map(
                group => ({
                    displayName:
                        group.displayName,

                    description:
                        group.description,

                    buckets:
                        group.buckets.map(
                            bucket => ({
                                ...bucket,
                            }),
                        ),
                }),
            ),

        models: Array.isArray(snapshot.models)
            ? snapshot.models.map(m => ({ ...m }))
            : undefined,
    };

    state.accounts[
        normalized
    ] =
        stored;

    await context.globalState.update(
        STORAGE_KEY,
        state,
    );

    return stored;
}

export async function removeManagedAccountUsageSnapshot(
    context: vscode.ExtensionContext,
    email: string,
): Promise<boolean> {
    const normalized =
        normalizeEmail(
            email,
        );

    const existing =
        context.globalState.get<UsageSnapshotState>(
            STORAGE_KEY,
        );

    if (
        !existing ||
        existing.version !== 1 ||
        !existing.accounts[
            normalized
        ]
    ) {
        return false;
    }

    const accounts = {
        ...existing.accounts,
    };

    delete accounts[
        normalized
    ];

    await context.globalState.update(
        STORAGE_KEY,
        {
            version: 1,
            accounts,
        } satisfies UsageSnapshotState,
    );

    return true;
}

export function getAllSnapshotBuckets(
    snapshot?: Partial<AntigravityQuotaSummarySnapshot>,
): AntigravityQuotaSummaryBucket[] {
    if (!snapshot) {
        return [];
    }
    const rootBuckets = Array.isArray(snapshot.buckets) ? snapshot.buckets : [];
    if (rootBuckets.length > 0) {
        return rootBuckets;
    }
    if (Array.isArray(snapshot.groups)) {
        return snapshot.groups.flatMap(group =>
            Array.isArray(group?.buckets) ? group.buckets : [],
        );
    }
    return [];
}

export function getAccountRemainingPercent(
    snapshot?: ManagedAccountUsageSnapshot,
): number | undefined {
    const buckets = getAllSnapshotBuckets(snapshot);
    if (buckets.length === 0) {
        return undefined;
    }
    let minFraction: number | undefined;
    for (const b of buckets) {
        if (typeof b.remainingFraction === "number" && !b.disabled) {
            if (minFraction === undefined || b.remainingFraction < minFraction) {
                minFraction = b.remainingFraction;
            }
        }
    }
    return minFraction !== undefined ? Math.max(0, Math.min(100, Math.round(minFraction * 100))) : undefined;
}

/**
 * Returns a human-friendly quota breakdown per model family (e.g. "Gemini: 100% · Claude: 5%").
 * If no breakdown is available, falls back to single minimum percentage or undefined.
 */
export function getAccountQuotaBreakdown(
    snapshot?: ManagedAccountUsageSnapshot,
): string | undefined {
    if (!snapshot) {
        return undefined;
    }

    const modelSummaries: { name: string; percent: number }[] = [];

    if (Array.isArray(snapshot.groups) && snapshot.groups.length > 0) {
        for (const group of snapshot.groups) {
            let label = group.displayName?.trim() || "Model";
            if (/claude/i.test(label)) {
                label = "Claude";
            } else if (/gemini/i.test(label)) {
                label = "Gemini";
            }

            const activeBuckets = (group.buckets || []).filter(
                b => typeof b.remainingFraction === "number" && !b.disabled,
            );
            if (activeBuckets.length > 0) {
                let minPct = 100;
                for (const b of activeBuckets) {
                    const pct = Math.max(0, Math.min(100, Math.round(b.remainingFraction! * 100)));
                    if (pct < minPct) {
                        minPct = pct;
                    }
                }
                modelSummaries.push({ name: label, percent: minPct });
            }
        }
    }

    if (modelSummaries.length === 0) {
        const buckets = getAllSnapshotBuckets(snapshot);
        if (buckets.length > 0) {
            const groupMap = new Map<string, number>();
            for (const b of buckets) {
                if (typeof b.remainingFraction === "number" && !b.disabled) {
                    let label = b.groupDisplayName?.trim() || "Quota";
                    if (/claude/i.test(label)) {
                        label = "Claude";
                    } else if (/gemini/i.test(label)) {
                        label = "Gemini";
                    }
                    const pct = Math.max(0, Math.min(100, Math.round(b.remainingFraction * 100)));
                    const existing = groupMap.get(label);
                    if (existing === undefined || pct < existing) {
                        groupMap.set(label, pct);
                    }
                }
            }
            for (const [name, percent] of groupMap.entries()) {
                modelSummaries.push({ name, percent });
            }
        }
    }

    if (modelSummaries.length > 0) {
        return modelSummaries.map(s => `${s.name}: ${s.percent}%`).join(" · ");
    }

    const minPct = getAccountRemainingPercent(snapshot);
    return minPct !== undefined ? `${minPct}% quota` : undefined;
}
