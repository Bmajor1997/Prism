import {
  cancelPublication,
  captionLimit,
  checkForm,
  copyProblem,
  decidePost,
  disconnectSocial,
  editPost,
  ownerNote,
  preparePosts,
  privacy,
  resolveUnknown,
  schedulePublication,
  sweepVideos,
  textMark,
} from "./publishing.js";
import { finishSocial, platforms, startSocial } from "./social-oauth.js";
import { field, nameOf, pageOf, title } from "./view-kit.js";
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
export function publishingView(db, { product, publishing, base, query }) {
  const accounts = db
    .prepare(
      "SELECT * FROM social_accounts WHERE (?='' OR product=?) ORDER BY platform,name",
    )
    .all(product, product);
  const live = accounts.filter((a) => a.credential),
    usable = live.filter((a) => !a.error);
  const from =
    "SELECT p.*,a.platform,a.name account_name,a.credential,a.error account_error,c.status content_status,c.campaign FROM publications p JOIN social_accounts a ON a.id=p.account JOIN marketing_content c ON c.id=p.content WHERE (?='' OR p.product=?)";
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
      {
        [r.platform]: r.content,
        [r.platform + "Account"]: r.account,
        title: "Publish " + r.title,
      },
      "Publish again",
    ];
  const plans = db
    .prepare(
      "SELECT id,name,product FROM campaigns WHERE (?='' OR product=?) ORDER BY name",
    )
    .all(product, product);
  const planOf = (id) => plans.find((c) => c.id === id)?.name;
  // The exact text a platform receives, with whatever would stop it.
  const preview = (c) => ({
    type: "proof",
    from: platforms[c.platform].name,
    // Only YouTube has a title of its own.
    subject: c.platform === "youtube" ? c.title : null,
    body: c.body,
    footer: [],
    social: true,
    problem: copyProblem(c.platform, c.title, c.body),
    note: `${nameOf(db, c.product)} · ${planOf(c.campaign) ? "Campaign: " + planOf(c.campaign) : "No campaign"}. This exact text is published. A later edit cancels the publication.`,
  });
  const job = (r) => ({
    name: r.title,
    detail: where(r),
    status: statusTone[r.status],
    busy: ["uploading", "processing"].includes(r.status),
    problem: r.note,
    advice: advice[r.status],
    facts: [
      planOf(r.campaign) && ["Campaign", planOf(r.campaign)],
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
      ? c.status === "draft"
        ? "Send it for review when the text is ready."
        : "Read it and approve it. Only approved text can be published."
      : !publishing
        ? "Direct publishing is switched off. Download its package in the content calendar."
        : !reachable(c).length
          ? "Connect a " +
            platforms[c.platform].name +
            " account to publish it from here."
          : "Approved. Nothing is sent until you confirm a publication.",
    problem: copyProblem(c.platform, c.title, c.body),
    facts: [
      planOf(c.campaign) && ["Campaign", planOf(c.campaign)],
      c.scheduled && ["Planned", c.scheduled, "date"],
    ].filter(Boolean),
    actions: !product
      ? []
      : [
          offered.includes(c) && [
            "publish-schedule",
            { [c.platform]: c.id, title: "Publish " + c.title },
            "Publish",
          ],
          ["draft", "review"].includes(c.status) && [
            "publish-decide",
            {
              id: c.id,
              updated: c.updated,
              status: c.status === "draft" ? "review" : "approved",
              submit: c.status === "draft" ? "Send for review" : "Approve text",
              title:
                (c.status === "draft" ? "Send for review: " : "Approve: ") +
                c.title,
            },
            c.status === "draft" ? "Send for review" : "Approve",
          ],
          [
            "publish-edit",
            {
              id: c.id,
              mark: textMark(c),
              name: c.title,
              body: c.body,
              title: "Edit the " + platforms[c.platform].name + " text",
            },
            "Edit text",
          ],
          [
            "publish-prepare",
            {
              campaign: c.campaign ?? "",
              name: c.title,
              body: c.body,
              [c.platform]: "no",
              title: "Adapt for other platforms",
            },
            "Adapt for other platforms",
          ],
        ].filter(Boolean),
  });
  // Long stages have pages, and the count above them covers every page.
  const part = (rows, key) => {
    const page = pageOf(query, key, rows.length, 12);
    return [rows.slice(page.offset, page.offset + 12), page.pager];
  };
  const stage = (name, rows, draw, tone, key) => {
    const [shown, pager] = part(rows, key);
    return { name, tone, total: rows.length, pager, items: shown.map(draw) };
  };
  // What waits for an approval comes before unfinished drafts.
  const pending = drafts.toSorted(
    (a, b) => (b.status === "review") - (a.status === "review"),
  );
  const [waiting] = part(pending, "approval");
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
  // A fact with its date. Prism cannot read what a platform allows today.
  const reported = (label, account, note) => {
    const last = db
      .prepare(
        "SELECT max(finished) at FROM publications WHERE account=? AND note LIKE ?||'%'",
      )
      .get(account, note).at;
    return last ? [[label, new Date(last).toISOString(), "date"]] : [];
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
            [...by("unknown"), ...failed],
            job,
            "bad",
            "attention",
          ),
          stage(
            "On its way",
            [...by("uploading"), ...by("processing")],
            job,
            "accent",
            "moving",
          ),
          stage("Scheduled", by("scheduled"), job, "accent", "scheduled"),
          stage("Ready to publish", unsent, piece, "good", "ready"),
          stage("Needs approval", pending, piece, "neutral", "approval"),
        ],
        empty: "Nothing is waiting. Prepare a video post, then approve it.",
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
              : ["Connected", "good"],
            reason: a.error ? a.error : review[kind],
            facts: [
              ["First connected", a.created, "date"],
              ...reported(
                "Last held to private",
                a.id,
                "YouTube set this video to private",
              ),
              ...reported(
                "Last audience refused",
                a.id,
                "TikTok does not allow this audience",
              ),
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
          {
            key: "publish-prepare",
            action: "publish-prepare",
            title: "Prepare a video post",
            submit: "Save drafts",
            wide: true,
            steps: ["Message", "Platforms"],
            note: "Saves a draft for each platform you choose. Nothing is uploaded or published.",
            fields: [
              hidden,
              field("name", "Title", "text", { maxlength: 200 }),
              field("campaign", "Campaign", "select", {
                required: false,
                options: [["", "None"], ...plans.map((c) => [c.id, c.name])],
              }),
              field("body", "Caption", "textarea", {
                required: false,
                maxlength: 5000,
                wide: true,
              }),
              ...Object.entries(platforms).flatMap(([kind, p]) => [
                field(kind, p.name, "select", {
                  in: 1,
                  any: "Choose at least one platform",
                  options: [
                    ["same", "Use this title and caption"],
                    ["own", "Write its own"],
                    ["no", "Leave out"],
                  ],
                  wide: true,
                  hint: {
                    youtube:
                      "Title up to 100 characters, caption up to 5,000. No < or >",
                    instagram:
                      "Caption up to 2,200 characters. The title is only your own label",
                    tiktok:
                      "Caption up to 2,200 characters. The title is only your own label",
                  }[kind],
                }),
                field(kind + "Title", p.name + " title", "text", {
                  in: 1,
                  when: { [kind]: ["own"] },
                  maxlength: kind === "youtube" ? 100 : 200,
                  start: "name",
                }),
                field(kind + "Body", p.name + " caption", "textarea", {
                  in: 1,
                  when: { [kind]: ["own"] },
                  required: false,
                  maxlength: captionLimit[kind],
                  start: "body",
                }),
              ]),
            ],
          },
          pieces.length && {
            key: "publish-edit",
            action: "publish-edit",
            row: true,
            wide: true,
            title: "Edit the text",
            submit: "Save text",
            note: "Saving returns this item to draft, so it needs approval again. A publication that is still waiting is cancelled.",
            fields: [
              hidden,
              { name: "id", type: "hidden", value: "" },
              { name: "mark", type: "hidden", value: "" },
              field("name", "Title", "text", { maxlength: 200, wide: true }),
              field("body", "Caption", "textarea", {
                required: false,
                maxlength: 5000,
                wide: true,
              }),
            ],
          },
          waiting.length && {
            key: "publish-decide",
            action: "publish-decide",
            row: true,
            wide: true,
            title: "Review the text",
            submit: "Continue",
            fields: [
              hidden,
              { name: "id", type: "hidden", value: "" },
              { name: "updated", type: "hidden", value: "" },
              { name: "status", type: "hidden", value: "" },
              {
                name: "copy",
                type: "panel",
                by: "id",
                panels: Object.fromEntries(
                  waiting.map((c) => [c.id, preview(c)]),
                ),
              },
              field(
                "confirm",
                "I have read this text and approve it",
                "checkbox",
                { value: "approve", when: { status: ["approved"] } },
              ),
            ],
          },
          offered.length && {
            key: "publish-schedule",
            action: "publish-schedule",
            check: "publish-check",
            title: "Publish an approved video",
            submit: "Schedule publication",
            primary: true,
            wide: true,
            steps: ["Content", "Video", "Accounts and audience", "Review"],
            fields: [
              hidden,
              { name: "seen", type: "hidden", value: new Date().toISOString() },
              ...kinds.flatMap((kind) => [
                field(kind, platforms[kind].name, "select", {
                  required: false,
                  any: "Choose at least one approved item",
                  wide: true,
                  options: [
                    ["", "Do not publish here"],
                    ...offered
                      .filter((c) => c.platform === kind)
                      .map((c) => [c.id, c.title]),
                  ],
                }),
                {
                  name: kind + "Copy",
                  type: "panel",
                  by: kind,
                  panels: Object.fromEntries(
                    offered
                      .filter((c) => c.platform === kind)
                      .map((c) => [c.id, preview(c)]),
                  ),
                },
              ]),
              field("file", "MP4 video", "video", {
                in: 1,
                hint: "Up to 100 MB. Every platform you chose receives this same file. Held on this server until publishing ends",
              }),
              ...kinds.flatMap((kind) => [
                // Only accounts that have not received this content yet.
                ...choicesOf(kind).map(([accounts, ids]) =>
                  field(
                    kind + "Account",
                    platforms[kind].name + " account",
                    "select",
                    {
                      in: 2,
                      when: { [kind]: ids },
                      options: accounts.map((a) => [a.id, a.name]),
                    },
                  ),
                ),
                field(
                  kind + "Privacy",
                  platforms[kind].name + " audience",
                  "select",
                  {
                    in: 2,
                    when: { [kind]: byPlatform(kind) },
                    options: privacy[kind].map((k) => [
                      k,
                      audiences[k].split(" · ")[0],
                    ]),
                    hint: review[kind],
                  },
                ),
              ]),
              byPlatform("youtube").length &&
                field("kids", "Made for children, for YouTube", "select", {
                  in: 2,
                  when: { youtube: byPlatform("youtube") },
                  options: [
                    ["", "Choose an answer"],
                    ["no", "No"],
                    ["yes", "Yes"],
                  ],
                }),
              field("starts", "Publish time (UTC)", "datetime-local", {
                in: 2,
                required: false,
                hint: "Leave empty to publish now. Every platform uses this time",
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
                "Publish this video to every account listed here",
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
  "publish-prepare": preparePosts,
  // Editing withdraws the approval, which can leave a video without a use.
  "publish-edit": swept(editPost),
  "publish-decide": decidePost,
  "publish-check": checkForm,
  "publish-schedule": schedulePublication,
  "publish-cancel": swept(cancelPublication),
  "publish-resolve": resolveUnknown,
};
