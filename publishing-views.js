import {
  cancelPublication,
  checkPublication,
  disconnectSocial,
  ownerNote,
  privacy,
  resolveUnknown,
  schedulePublication,
  sweepVideos,
} from "./publishing.js";
import { finishSocial, platforms, startSocial } from "./social-oauth.js";
import { field, nameOf, title } from "./view-kit.js";
const audiences = {
  private: "Private · YouTube",
  unlisted: "Unlisted · YouTube",
  public: "Public · YouTube and Instagram",
  SELF_ONLY: "Only me · TikTok",
  MUTUAL_FOLLOW_FRIENDS: "Friends · TikTok",
  FOLLOWER_OF_CREATOR: "Followers · TikTok",
  PUBLIC_TO_EVERYONE: "Everyone · TikTok",
};
const statusNames = {
  scheduled: "Waiting",
  uploading: "Uploading",
  processing: "Processing on the platform",
  published: "Published",
  failed: "Failed",
  cancelled: "Cancelled",
  unknown: "Unknown. Check the account",
};
const statusTone = {
  scheduled: ["Scheduled", "accent"],
  uploading: ["Uploading", "accent"],
  processing: ["Processing", "accent"],
  published: ["Published", "good"],
  failed: ["Failed", "bad"],
  cancelled: ["Cancelled", "neutral"],
  unknown: ["Unknown", "warn"],
};
const [queue, history, places] = ["Queue", "History", "Accounts"];
const megabytes = (bytes) => (bytes / 1024 ** 2).toFixed(1) + " MB";
// What the owner can do about it. Nothing here is ever repeated by itself.
const advice = {
  scheduled: "Waiting for its time. You can still cancel it.",
  uploading:
    "Prism is sending the video. The platform does not report how much it has kept, so no percentage is shown.",
  processing:
    "The platform has the video and is preparing it. It is not published until the platform confirms it.",
  failed:
    "Prism did not get this published. Fix the reason above, then publish it again.",
  unknown:
    "The video may be public. Open the account and look for it, then record what you see. Prism never sends it again by itself.",
};
const review = {
  youtube:
    "Google keeps videos private until it has verified the application you connected.",
  instagram:
    "Needs a professional account, and an application that Meta has approved for publishing.",
  tiktok:
    "TikTok allows only private posts until it has audited the application you connected.",
};
export function publishingView(db, { product, publishing, base }) {
  const accounts = db
    .prepare(
      "SELECT * FROM social_accounts WHERE (?='' OR product=?) ORDER BY platform,name",
    )
    .all(product, product);
  const live = accounts.filter((a) => a.credential),
    usable = live.filter((a) => !a.error);
  const from =
    "SELECT p.*,a.platform,a.name account_name,a.credential,a.error account_error,c.status content_status FROM publications p JOIN social_accounts a ON a.id=p.account JOIN marketing_content c ON c.id=p.content WHERE (?='' OR p.product=?)";
  const rows = db
    .prepare(from + " ORDER BY p.created DESC LIMIT 100")
    .all(product, product);
  // The history is shortened. Open decisions and totals never are.
  const open = db
    .prepare(
      from +
        " AND p.status IN ('scheduled','uploading','processing','unknown') ORDER BY p.due",
    )
    .all(product, product);
  // A later attempt replaces an earlier failure. Content that was withdrawn or
  // an account that was removed leaves nothing to decide.
  const failed = db
    .prepare(
      from +
        " AND p.status='failed' AND c.status IN ('approved','scheduled') AND a.credential<>'' AND NOT EXISTS (SELECT 1 FROM publications o WHERE o.content=p.content AND o.account=p.account AND o.created>p.created) ORDER BY p.finished DESC",
    )
    .all(product, product);
  const pieces = db
    .prepare(
      "SELECT c.* FROM marketing_content c WHERE (?='' OR product=?) AND platform IN ('youtube','instagram','tiktok') ORDER BY updated DESC",
    )
    .all(product, product);
  const taken = new Set(
    db
      .prepare(
        "SELECT content||' '||account k FROM publications WHERE status IN ('scheduled','uploading','processing','published','unknown')",
      )
      .all()
      .map((r) => r.k),
  );
  // Content is offered only where an account can still receive it.
  const reachable = (c) =>
    usable.filter(
      (a) =>
        a.product === c.product &&
        a.platform === c.platform &&
        !taken.has(c.id + " " + a.id),
    );
  const approved = pieces.filter((c) =>
    ["approved", "scheduled"].includes(c.status),
  );
  const offered =
    publishing && product ? approved.filter((c) => reachable(c).length) : [];
  const unsent = approved.filter(
    (c) => !accounts.some((a) => taken.has(c.id + " " + a.id)),
  );
  const drafts = pieces.filter((c) => ["draft", "review"].includes(c.status));
  const hidden = { name: "product", type: "hidden", value: product };
  const totals = db
    .prepare(
      "SELECT status,note IS ? own,count(*) n FROM publications WHERE (?='' OR product=?) GROUP BY status,own",
    )
    .all(ownerNote, product, product);
  const count = (s, own = [0, 1]) =>
    totals
      .filter((r) => r.status === s && own.includes(r.own))
      .reduce((n, r) => n + r.n, 0);
  const recorded = count("published", [1]);
  const where = (r) =>
    [
      ...(product ? [] : [nameOf(db, r.product)]),
      platforms[r.platform].name +
        (r.account_name ? " · " + r.account_name : ""),
    ].join(" · ");
  const again = (r) =>
    offered.some(
      (c) => c.id === r.content && reachable(c).some((a) => a.id === r.account),
    ) && [
      "publish-schedule",
      { content: r.content, account: r.account, title: "Publish " + r.title },
      "Publish again",
    ];
  const job = (r) => ({
    name: r.title,
    detail: where(r),
    status: statusTone[r.status],
    busy: ["uploading", "processing"].includes(r.status),
    problem: r.note,
    advice: advice[r.status],
    facts: [
      r.status === "scheduled" && ["Publishes", r.due, "date"],
      ["Audience", audiences[JSON.parse(r.settings).privacy].split(" · ")[0]],
      ["Video", megabytes(r.bytes)],
      r.finished && ["Ended", r.finished, "date"],
    ].filter(Boolean),
    actions: !product
      ? []
      : [
          r.status === "scheduled" && [
            "publish-cancel",
            { id: r.id, title: "Cancel " + r.title },
            "Cancel",
          ],
          r.status === "unknown" && [
            "publish-resolve",
            { id: r.id, title: "Record the outcome of " + r.title },
            "Record what you see",
          ],
          r.status === "failed" && again(r),
        ].filter(Boolean),
    go:
      r.status === "failed" && (r.account_error || !r.credential)
        ? "Reconnect the account under Accounts first."
        : null,
  });
  const piece = (c) => ({
    name: c.title,
    detail: where(c),
    status: [title(c.status), c.status === "approved" ? "good" : "neutral"],
    advice: !["approved", "scheduled"].includes(c.status)
      ? "Approve it in the content calendar before it can be published."
      : !publishing
        ? "Direct publishing is switched off. Download its package in the content calendar."
        : !reachable(c).length
          ? "Connect a " +
            platforms[c.platform].name +
            " account to publish it from here."
          : "Approved. Nothing is sent until you confirm a publication.",
    facts: [c.scheduled && ["Planned", c.scheduled, "date"]].filter(Boolean),
    actions: offered.includes(c)
      ? [
          [
            "publish-schedule",
            { content: c.id, title: "Publish " + c.title },
            "Publish",
          ],
        ]
      : [],
  });
  const stage = (name, items, tone, empty) => ({ name, items, tone, empty });
  const by = (status) => open.filter((r) => r.status === status);
  const byPlatform = (kind) =>
    offered.filter((c) => c.platform === kind).map((c) => c.id);
  const choicesOf = (kind) => {
    const groups = new Map();
    for (const c of offered.filter((c) => c.platform === kind)) {
      const list = reachable(c),
        key = list.map((a) => a.id).join(" ");
      groups.set(key, [list, [...(groups.get(key)?.[1] ?? []), c.id]]);
    }
    return [...groups.values()];
  };
  const kinds = Object.keys(platforms).filter((k) => byPlatform(k).length);
  // The mark stays until the platform confirms a post that more people can see,
  // or until access is given again, perhaps with an approved application.
  const restricted = ({ id, created }) => {
    for (const p of db
      .prepare(
        "SELECT status,note,settings FROM publications WHERE account=? AND finished>=? AND status IN ('published','failed') ORDER BY finished DESC",
      )
      .all(id, Date.parse(created))) {
      if (/^(YouTube set this video|TikTok does not allow)/.test(p.note))
        return p.note;
      if (
        p.status === "published" &&
        p.note !== ownerNote &&
        !["private", "SELF_ONLY"].includes(JSON.parse(p.settings).privacy)
      )
        return null;
    }
    return null;
  };
  return {
    groups: [queue, history, places],
    alerts: publishing
      ? []
      : [
          "Direct publishing is switched off on this server. The operator can set PRISM_SOCIAL_PUBLISHING=enabled after the platform applications are approved. Publishing packages remain available without it.",
        ],
    visuals: [
      {
        type: "queue",
        group: queue,
        title: "Publishing queue",
        note: "Published means that the platform confirmed it.",
        stages: [
          stage(
            "Needs attention",
            [...by("unknown"), ...failed].map(job),
            "bad",
          ),
          stage(
            "On its way",
            [...by("uploading"), ...by("processing")].map(job),
            "accent",
          ),
          stage("Scheduled", by("scheduled").map(job), "accent"),
          stage("Ready to publish", unsent.map(piece), "good"),
          stage("Drafts", drafts.slice(0, 20).map(piece), "neutral"),
        ],
        more:
          drafts.length > 20
            ? `${drafts.length - 20} more drafts are in the content calendar.`
            : "",
        empty:
          "Nothing is waiting. Create YouTube, Instagram or TikTok content below, then approve it.",
      },
      {
        type: "sources",
        group: places,
        title: "Platforms",
        note: "What Prism knows about each platform. Prism cannot read whether a platform has approved your application.",
        items: Object.entries(platforms).flatMap(([kind, p]) => {
          const own = accounts.filter(
            (a) => a.platform === kind && a.credential,
          );
          const shared = [
            ["Can publish", "One MP4 video up to 100 MB"],
            [
              "Not supported",
              "Photos, text posts, comments and performance figures",
            ],
          ];
          const connect = publishing &&
            product && [
              "social-start",
              { platform: kind, title: "Connect " + p.name },
              own.length ? "Connect another" : "Connect",
            ];
          if (!own.length)
            return [
              {
                name: p.name,
                provider: "No account",
                status: ["Not connected", "neutral"],
                reason: review[kind],
                facts: shared,
                actions: [connect].filter(Boolean),
              },
            ];
          return own.map((a) => ({
            name: a.name,
            provider: [
              p.name,
              ...(product ? [] : [nameOf(db, a.product)]),
            ].join(" · "),
            status: a.error
              ? ["Reconnect needed", "bad"]
              : restricted(a)
                ? ["Private only", "warn"]
                : ["Connected", "good"],
            reason: a.error
              ? a.error
              : restricted(a)
                ? restricted(a)
                : review[kind],
            facts: [
              ["Access given", a.created, "date"],
              ["Application approval", "Check on the platform"],
              ...shared,
            ],
            actions: [
              connect && [
                connect[0],
                connect[1],
                a.error ? "Reconnect" : connect[2],
              ],
              product && [
                "social-disconnect",
                { account: a.id, title: "Disconnect " + a.name },
                "Disconnect",
              ],
            ].filter(Boolean),
          }));
        }),
      },
    ],
    cards: [
      [
        "Published",
        count("published", [0]),
        "n",
        "Confirmed by the platform" +
          (recorded ? " · " + recorded + " more recorded by you" : ""),
        undefined,
        { group: history },
      ],
      ["Failed", count("failed"), "n", "", undefined, { group: history }],
      ["Unknown", count("unknown"), "n", "", undefined, { group: history }],
      ["Cancelled", count("cancelled"), "n", "", undefined, { group: history }],
    ],
    tables: [
      {
        title: "Publishing history",
        group: history,
        open: true,
        note: "The 100 most recent.",
        columns: [
          ["Content"],
          ["Product"],
          ["Platform"],
          ["Account"],
          ["Audience"],
          ["Status"],
          ["Due or finished", "date"],
          ["Detail"],
          ["Evidence", "link"],
        ],
        rows: rows.map((r) => [
          r.title,
          nameOf(db, r.product),
          platforms[r.platform].name,
          r.account_name,
          audiences[JSON.parse(r.settings).privacy].split(" · ")[0],
          r.status === "published" && r.note === ownerNote
            ? "Published, recorded by you"
            : statusNames[r.status],
          r.finished ?? r.due,
          r.note ?? "",
          r.url ?? r.external ?? "None",
        ]),
        empty: "Nothing has been scheduled or published from Prism.",
      },
      {
        title: "Publishing accounts",
        group: places,
        columns: [
          ["Platform"],
          ["Account"],
          ["Product"],
          ["Status"],
          ["Connected"],
        ],
        rows: accounts.map((a) => [
          platforms[a.platform].name,
          a.name,
          nameOf(db, a.product),
          !a.credential
            ? "Disconnected"
            : a.error
              ? "Reconnect needed"
              : "Connected",
          a.created.slice(0, 10),
        ]),
        empty: "No publishing account is connected.",
      },
    ],
    forms: product
      ? [
          offered.length && {
            key: "publish-schedule",
            action: "publish-schedule",
            check: "publish-check",
            title: "Publish an approved video",
            submit: "Schedule publication",
            primary: true,
            wide: true,
            steps: ["Content", "Video", "Account and audience", "Review"],
            fields: [
              hidden,
              field("content", "Approved content", "select", {
                options: offered.map((c) => [
                  c.id,
                  c.title + " · " + platforms[c.platform].name,
                ]),
              }),
              {
                name: "copy",
                type: "panel",
                by: "content",
                in: 0,
                panels: Object.fromEntries(
                  offered.map((c) => [
                    c.id,
                    {
                      type: "proof",
                      from: platforms[c.platform].name,
                      // Only YouTube has a title of its own.
                      subject: c.platform === "youtube" ? c.title : null,
                      body: c.body,
                      footer: [],
                      social: true,
                      note: "This exact text is published. A later edit cancels the publication.",
                    },
                  ]),
                ),
              },
              field("file", "MP4 video", "video", {
                in: 1,
                hint: "Up to 100 MB. Held on this server until publishing ends",
              }),
              ...kinds.flatMap((kind) => [
                // Only accounts that have not received this content yet.
                ...choicesOf(kind).map(([accounts, ids]) =>
                  field(
                    "account",
                    platforms[kind].name + " account",
                    "select",
                    {
                      in: 2,
                      when: { content: ids },
                      options: accounts.map((a) => [a.id, a.name]),
                    },
                  ),
                ),
                field("privacy", platforms[kind].name + " audience", "select", {
                  in: 2,
                  when: { content: byPlatform(kind) },
                  options: privacy[kind].map((k) => [
                    k,
                    audiences[k].split(" · ")[0],
                  ]),
                  hint: review[kind],
                }),
              ]),
              byPlatform("youtube").length &&
                field("kids", "Made for children", "select", {
                  in: 2,
                  when: { content: byPlatform("youtube") },
                  options: [
                    ["", "Choose an answer"],
                    ["no", "No"],
                    ["yes", "Yes"],
                  ],
                }),
              field("starts", "Publish time (UTC)", "datetime-local", {
                in: 2,
                required: false,
                hint: "Leave empty to publish now",
                none: "Right away",
              }),
              {
                name: "summary",
                type: "summary",
                in: 3,
                label: "What will be published",
              },
              field(
                "confirm",
                "Publish this video to the chosen account",
                "checkbox",
                { value: "publish", in: 3 },
              ),
            ].filter(Boolean),
            note: "By publishing to TikTok you agree to TikTok's Music Usage Confirmation. Check that you hold the rights to all video and audio.",
          },
          by("scheduled").length && {
            key: "publish-cancel",
            action: "publish-cancel",
            row: true,
            title: "Cancel a waiting publication",
            submit: "Cancel publication",
            note: "The video is removed from this server. The content stays approved.",
            fields: [hidden, { name: "id", type: "hidden", value: "" }],
          },
          by("unknown").length && {
            key: "publish-resolve",
            action: "publish-resolve",
            row: true,
            title: "Record an unknown outcome",
            submit: "Record outcome",
            note: "Open the account and look for the video first. Prism saves your answer as recorded by you, not as confirmed by the platform.",
            fields: [
              hidden,
              { name: "id", type: "hidden", value: "" },
              field("outcome", "What the account shows", "select", {
                options: [
                  ["published", "The video is there"],
                  ["failed", "The video is not there"],
                ],
              }),
            ],
          },
          publishing && {
            key: "social-start",
            group: places,
            action: "social-start",
            title: "Connect a publishing account",
            submit: "Continue to the platform",
            fields: [
              hidden,
              field("platform", "Platform", "select", {
                options: Object.entries(platforms).map(([k, p]) => [k, p.name]),
              }),
              field("client", "Client ID or key"),
              field("clientSecret", "Client secret", "password"),
            ],
            note:
              "Use a developer application you own and register this redirect address exactly: " +
              (base ?? "") +
              "/social/return",
          },
          live.length && {
            key: "social-disconnect",
            group: places,
            row: true,
            danger: true,
            action: "social-disconnect",
            title: "Disconnect a publishing account",
            submit: "Disconnect account",
            fields: [
              hidden,
              field("account", "Account to remove", "select", {
                options: live.map((a) => [
                  a.id,
                  platforms[a.platform].name + " · " + a.name,
                ]),
              }),
              field(
                "confirm",
                "Remove access and cancel waiting publications. A video already sent becomes unknown",
                "checkbox",
                { value: "disconnect" },
              ),
            ],
          },
        ].filter(Boolean)
      : [],
    notes: [
      publishing &&
        !product &&
        "Choose a product to connect an account or publish.",
      "Published means the platform confirmed it. An unconfirmed result is shown as unknown and is never sent again automatically.",
      "Platforms limit applications that have not passed their review. YouTube can force videos to private, and TikTok can allow only private posts.",
      "Editing content after scheduling cancels its publication. Analytics stay on each platform.",
    ],
  };
}
// The video goes as soon as its publication ends.
const swept = (action) => async (db, v, c) => {
  const result = action(db, v);
  await sweepVideos(db, c.folder);
  return result;
};
export const publishingActions = {
  "social-start": startSocial,
  "social-finish": finishSocial,
  "social-disconnect": swept(disconnectSocial),
  "publish-check": (db, v, c) => {
    checkPublication(db, v, c);
  },
  "publish-schedule": schedulePublication,
  "publish-cancel": swept(cancelPublication),
  "publish-resolve": resolveUnknown,
};
