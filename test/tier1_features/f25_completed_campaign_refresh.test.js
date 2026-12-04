import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTestSandbox } from "../harness/sandbox.js";

let importSeq = 0;

function makeFutureIso(hours = 24) {
    return new Date(Date.now() + hours * 3600 * 1000).toISOString();
}

function makePastIso(hours = 24) {
    return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

function installTwitchFetchMock({ campaigns, campaignDetailsById, inventory, liveChannel = "emongg" }) {
    let streamLookupCount = 0;
    const calledOps = [];

    globalThis.fetch = async (url, opts = {}) => {
        if (String(url).includes("gql.twitch.tv/gql")) {
            const parsed = JSON.parse(opts.body || "{}");
            const isBatch = Array.isArray(parsed);
            const items = isBatch ? parsed : [parsed];

            const resolveOne = (req) => {
                const op = req?.operationName || "";
                calledOps.push(op);

                if (op === "ViewerDropsDashboard") {
                    return {
                        data: {
                            currentUser: {
                                id: "12345",
                                dropCampaigns: campaigns
                            }
                        }
                    };
                }
                if (op === "Inventory") {
                    return {
                        data: {
                            currentUser: {
                                id: "12345",
                                inventory
                            }
                        }
                    };
                }
                if (op === "DropCampaignDetails") {
                    const id = req?.variables?.dropID;
                    return {
                        data: {
                            user: {
                                dropCampaign: campaignDetailsById[id] || null
                            }
                        }
                    };
                }
                if (op === "DirectoryPage_Game") {
                    streamLookupCount++;
                    return {
                        data: {
                            game: {
                                streams: {
                                    edges: [
                                        {
                                            node: {
                                                broadcaster: {
                                                    login: liveChannel,
                                                    displayName: liveChannel
                                                }
                                            }
                                        }
                                    ]
                                }
                            }
                        }
                    };
                }
                if (op === "ChannelShell") {
                    return {
                        data: {
                            userOrError: {
                                id: "999001",
                                login: liveChannel,
                                displayName: liveChannel,
                                stream: {
                                    id: "stream-999",
                                    type: "live",
                                    viewersCount: 1500,
                                    game: { id: "515025", name: "Overwatch 2", displayName: "Overwatch 2" }
                                }
                            }
                        }
                    };
                }
                if (op === "PlaybackAccessToken") {
                    return {
                        data: {
                            streamPlaybackAccessToken: {
                                value: "mock-token",
                                signature: "mock-sig"
                            }
                        }
                    };
                }
                if (op === "DropCurrentSessionContext") {
                    return {
                        data: {
                            currentUser: {
                                dropCurrentSession: null
                            }
                        }
                    };
                }
                return { data: {} };
            };

            const payload = isBatch ? items.map(resolveOne) : resolveOne(items[0]);
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                json: async () => payload
            };
        }

        if (String(url).includes("usher.ttvnw.net")) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                text: async () => "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nhttps://video-weaver.ttvnw.net/playlist.m3u8\n"
            };
        }
        if (String(url).includes("playlist.m3u8")) {
            return {
                ok: true,
                status: 200,
                headers: new Headers(),
                text: async () => "#EXTM3U\n#EXTINF:2.0,\nhttps://video-edge.ttvnw.net/seg-1.ts\n"
            };
        }
        return {
            ok: true,
            status: 200,
            headers: new Headers(),
            text: async () => "",
            json: async () => ({})
        };
    };

    return {
        getStreamLookupCount: () => streamLookupCount,
        calledOps
    };
}

function sendRuntimeMessage(sandbox, msg) {
    return new Promise((resolve) => {
        const listeners = Array.from(sandbox.chrome.runtime.onMessage.listeners);
        for (const fn of listeners) {
            fn(msg, { id: sandbox.chrome.runtime.id }, (resp) => resolve(resp));
        }
    });
}

describe("Tier 1: Feature 25 - New Campaign Auto-Refresh After Completed Campaign", () => {
    let sandbox;

    beforeEach(async () => {
        sandbox = setupTestSandbox();
        if (!sandbox.chrome.runtime.onStartup) {
            sandbox.chrome.runtime.onStartup = { addListener() {} };
        }
        if (!sandbox.chrome.runtime.onInstalled) {
            sandbox.chrome.runtime.onInstalled = { addListener() {} };
        }
        if (!sandbox.chrome.alarms.clearAll) {
            sandbox.chrome.alarms.clearAll = async () => { sandbox.chrome._alarms.clear(); return true; };
        }
        await sandbox.chrome.cookies.set({
            url: "https://www.twitch.tv",
            name: "auth-token",
            value: "oauth-test-token",
            domain: ".twitch.tv"
        });
        await sandbox.chrome.cookies.set({
            url: "https://www.twitch.tv",
            name: "unique_id",
            value: "device-test-id",
            domain: ".twitch.tv"
        });
    });

    afterEach(async () => {
        if (sandbox?.chrome?.runtime?.onMessage?.listeners?.size > 0) {
            await sendRuntimeMessage(sandbox, { type: "toggleExt", data: false });
        }
    });

    it("F25-T1: Completed manual game stays cleanly completed (no restart flash) when only the old claimed campaign remains ACTIVE on dashboard", async () => {
        const oldCampId = "camp-ow-old";
        const oldDropId = "drop-ow-old-1";
        const oldBenefitId = "benefit-ow-old-1";

        await sandbox.chrome.storage.local.set({
            exEnabled: true,
            autoDropGames: [],
            oauthToken: "oauth-test-token",
            userId: "12345",
            activeStream: {
                campaign: {
                    game: { name: "Overwatch 2" },
                    onCamp: 0,
                    curWatching: null,
                    slug: "overwatch-2",
                    status: "completed",
                    isManual: true,
                    isCompleted: true,
                    endsAt: Date.now() + 86400000
                },
                campaigns: [
                    {
                        id: oldCampId,
                        game: "Overwatch 2",
                        endsAt: Date.now() + 86400000,
                        minutesNeeded: 60,
                        minutesWatched: 60,
                        streamers: [],
                        items: [
                            {
                                id: oldDropId,
                                benefitId: oldBenefitId,
                                name: "Old Spray",
                                reqTime: 60,
                                self: { isClaimed: true, currentMinutesWatched: 60 }
                            }
                        ]
                    }
                ]
            }
        });

        const mock = installTwitchFetchMock({
            campaigns: [
                {
                    id: oldCampId,
                    name: "Old OW Campaign",
                    status: "ACTIVE",
                    startAt: makePastIso(48),
                    endAt: makeFutureIso(24),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                }
            ],
            campaignDetailsById: {
                [oldCampId]: {
                    id: oldCampId,
                    name: "Old OW Campaign",
                    status: "ACTIVE",
                    startAt: makePastIso(48),
                    endAt: makeFutureIso(24),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: oldDropId,
                            name: "Old Spray",
                            requiredMinutesWatched: 60,
                            endAt: makeFutureIso(24),
                            benefitEdges: [{ benefit: { id: oldBenefitId, name: "Old Spray", imageAssetURL: "" } }]
                        }
                    ]
                }
            },
            inventory: {
                // Twitch often removes completed campaigns from dropCampaignsInProgress, leaving only gameEventDrops
                dropCampaignsInProgress: [],
                gameEventDrops: [{ id: oldBenefitId, name: "Old Spray" }]
            }
        });

        await import(`../../background.js?t=${++importSeq}`);
        await sandbox.chrome.alarms.trigger("dropCheckAlarm");

        const stored = await sandbox.chrome.storage.local.get("activeStream");
        assert.equal(stored.activeStream.campaign.status, "completed");
        assert.equal(stored.activeStream.campaign.isCompleted, true);
        assert.equal(mock.getStreamLookupCount(), 0, "Should not search streams or restart already-completed campaign");
    });

    it("F25-T2: Completed manual game automatically refreshes into newly released campaign for the same game on dropCheckAlarm", async () => {
        const oldCampId = "camp-ow-old";
        const newCampId = "camp-ow-new";
        const oldDropId = "drop-ow-old-1";
        const oldBenefitId = "benefit-ow-old-1";
        const newDropId = "drop-ow-new-1";
        const newBenefitId = "benefit-ow-new-1";

        await sandbox.chrome.storage.local.set({
            exEnabled: true,
            autoDropGames: [],
            oauthToken: "oauth-test-token",
            userId: "12345",
            activeStream: {
                campaign: {
                    game: { name: "Overwatch 2" },
                    onCamp: 0,
                    curWatching: null,
                    slug: "overwatch-2",
                    status: "completed",
                    isManual: true,
                    isCompleted: true,
                    endsAt: Date.now() + 86400000
                },
                campaigns: [
                    {
                        id: oldCampId,
                        game: "Overwatch 2",
                        endsAt: Date.now() + 86400000,
                        minutesNeeded: 60,
                        minutesWatched: 60,
                        streamers: [],
                        items: [
                            {
                                id: oldDropId,
                                benefitId: oldBenefitId,
                                name: "Old Spray",
                                reqTime: 60,
                                self: { isClaimed: true, currentMinutesWatched: 60 }
                            }
                        ]
                    }
                ]
            }
        });

        installTwitchFetchMock({
            campaigns: [
                {
                    id: oldCampId,
                    name: "Old OW Campaign",
                    status: "ACTIVE",
                    startAt: makePastIso(48),
                    endAt: makeFutureIso(24),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                },
                {
                    id: newCampId,
                    name: "Season 15 Launch Drops",
                    status: "ACTIVE",
                    startAt: makePastIso(1),
                    endAt: makeFutureIso(72),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                }
            ],
            campaignDetailsById: {
                [oldCampId]: {
                    id: oldCampId,
                    name: "Old OW Campaign",
                    status: "ACTIVE",
                    endAt: makeFutureIso(24),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: oldDropId,
                            name: "Old Spray",
                            requiredMinutesWatched: 60,
                            endAt: makeFutureIso(24),
                            benefitEdges: [{ benefit: { id: oldBenefitId, name: "Old Spray", imageAssetURL: "" } }]
                        }
                    ]
                },
                [newCampId]: {
                    id: newCampId,
                    name: "Season 15 Launch Drops",
                    status: "ACTIVE",
                    endAt: makeFutureIso(72),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: newDropId,
                            name: "New Legendary Skin",
                            requiredMinutesWatched: 120,
                            endAt: makeFutureIso(72),
                            benefitEdges: [{ benefit: { id: newBenefitId, name: "New Legendary Skin", imageAssetURL: "" } }]
                        }
                    ]
                }
            },
            inventory: {
                dropCampaignsInProgress: [],
                gameEventDrops: [{ id: oldBenefitId, name: "Old Spray" }]
            }
        });

        await import(`../../background.js?t=${++importSeq}`);
        await sandbox.chrome.alarms.trigger("dropCheckAlarm");

        const stored = await sandbox.chrome.storage.local.get("activeStream");
        assert.equal(stored.activeStream.campaign.status, "watching");
        assert.equal(stored.activeStream.campaign.isCompleted, false);
        assert.equal(stored.activeStream.campaign.isManual, true);
        assert.equal(stored.activeStream.campaign.curWatching, "emongg");
        assert.ok(
            stored.activeStream.campaigns.some(c => c.id === newCampId),
            "New campaign should be loaded into activeStream.campaigns"
        );
    });

    it("F25-T3: Manual Sync (p:getCurrentDrops with forceRefresh) immediately refreshes a completed game into a newly released campaign", async () => {
        const oldCampId = "camp-ow-old";
        const newCampId = "camp-ow-wave2";

        await sandbox.chrome.storage.local.set({
            exEnabled: true,
            autoDropGames: [],
            oauthToken: "oauth-test-token",
            userId: "12345",
            activeStream: {
                campaign: {
                    game: { name: "Overwatch 2" },
                    onCamp: 0,
                    curWatching: null,
                    slug: "overwatch-2",
                    status: "completed",
                    isManual: true,
                    isCompleted: true,
                    endsAt: Date.now() + 86400000
                },
                campaigns: [
                    {
                        id: oldCampId,
                        game: "Overwatch 2",
                        endsAt: Date.now() + 86400000,
                        minutesNeeded: 60,
                        minutesWatched: 60,
                        streamers: [],
                        items: [
                            {
                                id: "old-drop-1",
                                benefitId: "old-ben-1",
                                name: "Old Drop",
                                reqTime: 60,
                                self: { isClaimed: true, currentMinutesWatched: 60 }
                            }
                        ]
                    }
                ]
            }
        });

        installTwitchFetchMock({
            campaigns: [
                {
                    id: newCampId,
                    name: "Wave 2 Drops",
                    status: "ACTIVE",
                    startAt: makePastIso(1),
                    endAt: makeFutureIso(48),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                }
            ],
            campaignDetailsById: {
                [newCampId]: {
                    id: newCampId,
                    name: "Wave 2 Drops",
                    status: "ACTIVE",
                    endAt: makeFutureIso(48),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: "wave2-drop-1",
                            name: "Wave 2 Emote",
                            requiredMinutesWatched: 60,
                            endAt: makeFutureIso(48),
                            benefitEdges: [{ benefit: { id: "wave2-ben-1", name: "Wave 2 Emote", imageAssetURL: "" } }]
                        }
                    ]
                }
            },
            inventory: {
                dropCampaignsInProgress: [],
                gameEventDrops: [{ id: "old-ben-1", name: "Old Drop" }]
            }
        });

        await import(`../../background.js?t=${++importSeq}`);
        const resp = await sendRuntimeMessage(sandbox, {
            type: "p:getCurrentDrops",
            data: { forceRefresh: true }
        });

        assert.equal(resp.ok, true);
        assert.equal(resp.activeStream.campaign.status, "watching");
        assert.equal(resp.activeStream.campaign.isCompleted, false);
        assert.ok(resp.activeStream.campaigns.some(c => c.id === newCampId));
    });

    it("F25-T4: Watchdog seamlessly transitions to newly released same-game campaign when current campaign completes", async () => {
        const oldCampId = "camp-ow-1";
        const newCampId = "camp-ow-2";

        await sandbox.chrome.storage.local.set({
            exEnabled: true,
            autoDropGames: ["Overwatch 2"],
            oauthToken: "oauth-test-token",
            userId: "12345",
            activeStream: {
                campaign: {
                    game: { name: "Overwatch 2" },
                    onCamp: 0,
                    curWatching: "emongg",
                    slug: "overwatch-2",
                    status: "watching",
                    isManual: false,
                    isCompleted: false,
                    endsAt: Date.now() + 86400000
                },
                campaigns: [
                    {
                        id: oldCampId,
                        game: "Overwatch 2",
                        endsAt: Date.now() + 86400000,
                        minutesNeeded: 60,
                        minutesWatched: 59,
                        streamers: [],
                        items: [
                            {
                                id: "ow1-drop-1",
                                benefitId: "ow1-ben-1",
                                name: "Camp 1 Reward",
                                reqTime: 60,
                                self: { isClaimed: false, currentMinutesWatched: 59 }
                            }
                        ]
                    }
                ]
            }
        });

        installTwitchFetchMock({
            campaigns: [
                {
                    id: oldCampId,
                    name: "Camp 1",
                    status: "ACTIVE",
                    startAt: makePastIso(24),
                    endAt: makeFutureIso(24),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                },
                {
                    id: newCampId,
                    name: "Camp 2",
                    status: "ACTIVE",
                    startAt: makePastIso(1),
                    endAt: makeFutureIso(72),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                }
            ],
            campaignDetailsById: {
                [oldCampId]: {
                    id: oldCampId,
                    name: "Camp 1",
                    status: "ACTIVE",
                    endAt: makeFutureIso(24),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: "ow1-drop-1",
                            name: "Camp 1 Reward",
                            requiredMinutesWatched: 60,
                            endAt: makeFutureIso(24),
                            benefitEdges: [{ benefit: { id: "ow1-ben-1", name: "Camp 1 Reward", imageAssetURL: "" } }]
                        }
                    ]
                },
                [newCampId]: {
                    id: newCampId,
                    name: "Camp 2",
                    status: "ACTIVE",
                    endAt: makeFutureIso(72),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: "ow2-drop-1",
                            name: "Camp 2 Reward",
                            requiredMinutesWatched: 90,
                            endAt: makeFutureIso(72),
                            benefitEdges: [{ benefit: { id: "ow2-ben-1", name: "Camp 2 Reward", imageAssetURL: "" } }]
                        }
                    ]
                }
            },
            inventory: {
                dropCampaignsInProgress: [
                    {
                        id: oldCampId,
                        status: "ACTIVE",
                        endAt: makeFutureIso(24),
                        game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                        timeBasedDrops: [
                            {
                                id: "ow1-drop-1",
                                requiredMinutesWatched: 60,
                                endAt: makeFutureIso(24),
                                self: { isClaimed: true, currentMinutesWatched: 60 },
                                benefitEdges: [{ benefit: { id: "ow1-ben-1", name: "Camp 1 Reward", imageAssetURL: "" } }]
                            }
                        ]
                    }
                ],
                gameEventDrops: [{ id: "ow1-ben-1", name: "Camp 1 Reward" }]
            }
        });

        await import(`../../background.js?t=${++importSeq}`);
        await sandbox.chrome.alarms.trigger("watchdogAlarm");

        const stored = await sandbox.chrome.storage.local.get("activeStream");
        assert.equal(stored.activeStream.campaign.status, "watching");
        assert.equal(stored.activeStream.campaign.isCompleted, false);
        assert.ok(
            stored.activeStream.campaigns.some(c => c.id === newCampId),
            "Watchdog should seamlessly load the newly released Camp 2"
        );
    });

    it("F25-T5: Auto-queued completed game on cooldown bypasses cooldown immediately when a brand-new campaign ID is released", async () => {
        const oldCampId = "camp-ow-old";
        const newCampId = "camp-ow-fresh";

        await sandbox.chrome.storage.local.set({
            exEnabled: true,
            autoDropGames: ["Overwatch 2", "VALORANT"],
            unstreamableGamesCooldown: { "Overwatch 2": Date.now() },
            oauthToken: "oauth-test-token",
            userId: "12345",
            activeStream: {
                campaign: {
                    game: { name: "Overwatch 2" },
                    onCamp: 0,
                    curWatching: null,
                    slug: "overwatch-2",
                    status: "completed",
                    isManual: false,
                    isCompleted: true,
                    endsAt: Date.now() + 86400000
                },
                campaigns: [
                    {
                        id: oldCampId,
                        game: "Overwatch 2",
                        endsAt: Date.now() + 86400000,
                        minutesNeeded: 60,
                        minutesWatched: 60,
                        streamers: [],
                        items: [
                            {
                                id: "old-drop-1",
                                benefitId: "old-ben-1",
                                name: "Old Drop",
                                reqTime: 60,
                                self: { isClaimed: true, currentMinutesWatched: 60 }
                            }
                        ]
                    }
                ]
            }
        });

        installTwitchFetchMock({
            campaigns: [
                {
                    id: newCampId,
                    name: "Brand New OW Drop",
                    status: "ACTIVE",
                    startAt: makePastIso(1),
                    endAt: makeFutureIso(48),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" }
                }
            ],
            campaignDetailsById: {
                [newCampId]: {
                    id: newCampId,
                    name: "Brand New OW Drop",
                    status: "ACTIVE",
                    endAt: makeFutureIso(48),
                    game: { id: "515025", displayName: "Overwatch 2", name: "Overwatch 2" },
                    timeBasedDrops: [
                        {
                            id: "fresh-drop-1",
                            name: "Fresh Skin",
                            requiredMinutesWatched: 60,
                            endAt: makeFutureIso(48),
                            benefitEdges: [{ benefit: { id: "fresh-ben-1", name: "Fresh Skin", imageAssetURL: "" } }]
                        }
                    ]
                }
            },
            inventory: {
                dropCampaignsInProgress: [],
                gameEventDrops: [{ id: "old-ben-1", name: "Old Drop" }]
            }
        });

        await import(`../../background.js?t=${++importSeq}`);
        await sandbox.chrome.alarms.trigger("dropCheckAlarm");

        const stored = await sandbox.chrome.storage.local.get("activeStream");
        assert.equal(stored.activeStream.campaign.status, "watching");
        assert.equal(stored.activeStream.campaign.isCompleted, false);
        assert.ok(stored.activeStream.campaigns.some(c => c.id === newCampId));
    });
});
