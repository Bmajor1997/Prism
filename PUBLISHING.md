# Video publishing

Prism can publish an approved MP4 to YouTube, Instagram or TikTok through accounts the owner connects. It is off by default. Manual publishing packages work without it.

## Owner setup

1. The operator sets `PRISM_SOCIAL_PUBLISHING=enabled` and `PRISM_VAULT_KEY`. Hosted use also needs `PRISM_ORIGIN`.
2. Create a developer application on each platform and register `<your address>/social/return` as its redirect address. Instagram and TikTok need a public HTTPS address.
3. In Marketing → Social media, choose the product and connect the account with that application's client ID and secret.

| Platform  | Application                                                      | Access requested                                                 | Until the application is approved            |
| --------- | ---------------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------- |
| YouTube   | Google Cloud project with YouTube Data API v3                    | `youtube.upload`, `youtube.readonly`                             | Uploads can be forced to private             |
| Instagram | Meta application with Instagram Login and a professional account | `instagram_business_basic`, `instagram_business_content_publish` | Only accounts with a role on the application |
| TikTok    | TikTok application with Content Posting API and Direct Post      | `user.info.basic`, `video.publish`                               | Only private posts are allowed               |

Platform rules, reviews and quotas change. Check each platform's current terms before connecting.

## Publishing

In Marketing → Social media, **Prepare a video post** turns one message into a draft for YouTube, Instagram and TikTok. Each platform can use the shared title and caption or its own, and Prism checks the limits of each. An existing item can be adapted for other platforms in the same way. Each draft goes through review and approval by itself. The approval covers the text that was shown, so it is refused if the text has changed since.

Publishing needs approved content. Choose an item for one or more platforms, then one video, an account and an audience for each platform, and a time. Then confirm. Every platform gets its own publication, with its own status, cancellation and result. If one platform is refused, none is scheduled. The platforms share one stored copy of the video, which is deleted when the last publication ends.

Each publication covers one saved title, caption and video. Changing the content or withdrawing approval before the start cancels it, even if the same copy is approved again. A publication that could not start within a day of its planned time is cancelled instead of being posted late.

Videos up to 100 MB are held in the `publish` folder of the data directory and deleted when the publication ends. Unused uploads are deleted after a day. One video uploads at a time, and uploads stop when the server is low on storage. Videos go to YouTube and TikTok in small parts. Instagram takes the whole video at once and allows no pause, so its largest files need an upload speed of about 25 Mbit/s. Backups do not include them, so a waiting publication restored from a backup fails and asks for the video again. After a restore, compare the account with the history before scheduling again, because a video may have been posted after the backup was made.

The dialog plays the chosen video from the owner's device before anything is uploaded. The percentage covers only the upload to this server, and closing the dialog stops it. Platforms do not report how much they have kept, so later stages show no percentage. Prism also cannot read whether a platform has approved the owner's application.

The content calendar shows publications beside planned content and filters by platform and product.

## Results

Prism reports **Published** only after the platform confirms it. An interrupted YouTube upload continues from the bytes YouTube already holds. Instagram and TikTok are asked for the status before any further step.

When a platform gives no final answer, the result is **Unknown** and is never sent again automatically. Check the account and record what happened. Outcomes you record are counted separately from those the platform confirmed.

When a platform ends access, the account shows **Reconnect needed**. Prism renews Instagram access in the background while publishing is enabled.

Disconnecting deletes the stored access from Prism and keeps the history. It works while publishing is switched off. A video that was already being processed becomes unknown. Remove access on the platform as well. Performance figures stay on each platform.

## Verification status

Authorization, uploads, interruptions and failures are tested with fixtures. No real account has been connected and nothing has been published.
