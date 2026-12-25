import {
  cancelPublication,
  checkPublication,
  disconnectSocial,
  ownerNote,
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
export function publishingView(db, { product, publishing, base }) {
  const accounts = db
    .prepare(
      "SELECT * FROM social_accounts WHERE (?='' OR product=?) ORDER BY platform,name",
    )
    .all(product, product);
  const live = accounts.filter((a) => a.credential);
  const rows = db
    .prepare(
      `SELECT p.*,a.platform,a.name account_name FROM publications p JOIN social_accounts a ON a.id=p.account WHERE (?='' OR p.product=?) ORDER BY p.created DESC LIMIT 100`,
    )
    .all(product, product);
  const content = db
    .prepare(
      "SELECT id,title,platform FROM marketing_content WHERE product=? AND status IN ('approved','scheduled') AND platform IN ('youtube','instagram','tiktok') ORDER BY updated DESC",
    )
    .all(product);
  const hidden = { name: "product", type: "hidden", value: product };
  // The history is shortened. Open decisions and totals never are.
  const open = (status) =>
    db
      .prepare(
        "SELECT p.*,a.name account_name FROM publications p JOIN social_accounts a ON a.id=p.account WHERE p.product=? AND p.status=? ORDER BY p.created DESC",
      )
      .all(product, status);
  const waiting = open("scheduled"),
    unknown = open("unknown");
  const totals = db
    .prepare(
      "SELECT status,note IS ? own,count(*) n FROM publications WHERE (?='' OR product=?) GROUP BY status,own",
    )
    .all(ownerNote, product, product);
  const options = (list) =>
    list.map((r) => [r.id, r.title + " · " + r.account_name]);
  const count = (s, own = [0, 1]) =>
    totals
      .filter((r) => r.status === s && own.includes(r.own))
      .reduce((n, r) => n + r.n, 0);
  const recorded = count("published", [1]);
  return {
    cards: rows.length
      ? [
          [
            "Published",
            count("published", [0]),
            "n",
            "Confirmed by the platform" +
              (recorded ? " · " + recorded + " more recorded by you" : ""),
          ],
          [
            "In progress",
            count("scheduled") + count("uploading") + count("processing"),
            "n",
            "Not yet published",
          ],
          [
            "Need attention",
            count("failed") + count("unknown"),
            "n",
            "Failed or unconfirmed",
          ],
        ]
      : [],
    tables: [
      {
        title: "Publishing history",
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
          publishing &&
            live.length &&
            content.length && {
              action: "publish-schedule",
              check: "publish-check",
              title: "Publish an approved video",
              submit: "Schedule publication",
              fields: [
                hidden,
                field("content", "Approved content", "select", {
                  options: content.map((c) => [
                    c.id,
                    c.title + " · " + title(c.platform),
                  ]),
                }),
                field("account", "Account", "select", {
                  options: live.map((a) => [
                    a.id,
                    platforms[a.platform].name + " · " + a.name,
                  ]),
                }),
                field("file", "MP4 video", "video", {
                  hint: "Up to 100 MB. Held on this server until publishing ends",
                }),
                field("privacy", "Audience", "select", {
                  options: Object.entries(audiences),
                }),
                field("kids", "Made for children", "select", {
                  required: false,
                  options: [
                    ["", "Not a YouTube video"],
                    ["no", "No"],
                    ["yes", "Yes"],
                  ],
                }),
                field("starts", "Publish time (UTC)", "datetime-local", {
                  required: false,
                  hint: "Leave empty to publish now",
                }),
                field(
                  "confirm",
                  "Publish this video to the chosen account",
                  "checkbox",
                  { value: "publish" },
                ),
              ],
              note: "By publishing to TikTok you agree to TikTok's Music Usage Confirmation. Check that you hold the rights to all video and audio.",
            },
          waiting.length && {
            action: "publish-cancel",
            title: "Cancel a waiting publication",
            submit: "Cancel publication",
            fields: [
              hidden,
              field("id", "Publication", "select", {
                options: options(waiting),
              }),
            ],
          },
          unknown.length && {
            action: "publish-resolve",
            title: "Record an unknown outcome",
            submit: "Record outcome",
            fields: [
              hidden,
              field("id", "Publication", "select", {
                options: options(unknown),
              }),
              field("outcome", "What the account shows", "select", {
                options: [
                  ["published", "The video is there"],
                  ["failed", "The video is not there"],
                ],
              }),
            ],
          },
          publishing && {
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
      !publishing &&
        "Direct publishing is switched off on this server. The operator can set PRISM_SOCIAL_PUBLISHING=enabled after the platform applications are approved. Publishing packages remain available without it.",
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
