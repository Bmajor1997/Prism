export function migrate(db) {
  db.exec(
    `PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);`,
  );
  const migrations = [
    `CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
 CREATE TABLE IF NOT EXISTS entries(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),kind TEXT CHECK(kind IN ('revenue','expense')) NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),date TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS campaigns(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),name TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'draft');`,
    `CREATE TABLE sessions(hash TEXT PRIMARY KEY,expires INTEGER NOT NULL);
 CREATE TABLE audit(id INTEGER PRIMARY KEY,action TEXT NOT NULL,created TEXT NOT NULL);
 CREATE TABLE integrations(product TEXT PRIMARY KEY REFERENCES products(id),repository TEXT NOT NULL,last_sync TEXT,error TEXT);
 CREATE TABLE development_events(product TEXT NOT NULL REFERENCES products(id),source_id TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL,published TEXT,PRIMARY KEY(product,source_id));
 CREATE INDEX entries_product_date ON entries(product,date);`,
    `CREATE TABLE webhook_receipts(product TEXT NOT NULL REFERENCES products(id),event TEXT NOT NULL,PRIMARY KEY(product,event));
 CREATE TABLE provider_ledger(product TEXT NOT NULL REFERENCES products(id),event TEXT NOT NULL,transaction_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('revenue','refund')),cents INTEGER NOT NULL CHECK(cents>=0),date TEXT NOT NULL,currency TEXT NOT NULL,basis TEXT NOT NULL,PRIMARY KEY(product,event),UNIQUE(product,transaction_id,kind));`,
    `CREATE TABLE firebase_connections(product TEXT PRIMARY KEY REFERENCES products(id),project TEXT NOT NULL,credential TEXT NOT NULL,last_sync TEXT,status TEXT NOT NULL DEFAULT 'not_synced',snapshot TEXT);
 CREATE TABLE payouts(product TEXT NOT NULL REFERENCES products(id),reference TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),fees INTEGER NOT NULL CHECK(fees>=0),date TEXT NOT NULL,PRIMARY KEY(product,reference));
 CREATE TABLE reconciliations(product TEXT NOT NULL REFERENCES products(id),month TEXT NOT NULL,expected_gross INTEGER NOT NULL,expected_refunds INTEGER NOT NULL,source TEXT NOT NULL,checked TEXT NOT NULL,PRIMARY KEY(product,month));`,
    `CREATE TABLE notifications(key TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),severity TEXT NOT NULL,title TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL,read INTEGER NOT NULL DEFAULT 0,dismissed INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1);
 CREATE INDEX notification_product_updated ON notifications(product,updated);
 CREATE TABLE webhook_health(product TEXT PRIMARY KEY REFERENCES products(id),last_received TEXT NOT NULL,deliveries INTEGER NOT NULL DEFAULT 0);`,
    `ALTER TABLE campaigns ADD COLUMN objective TEXT NOT NULL DEFAULT '';
 ALTER TABLE campaigns ADD COLUMN audience TEXT NOT NULL DEFAULT '';
 ALTER TABLE campaigns ADD COLUMN budget INTEGER;
 ALTER TABLE campaigns ADD COLUMN starts TEXT;
 ALTER TABLE campaigns ADD COLUMN ends TEXT;
 CREATE TABLE marketing_content(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),campaign TEXT REFERENCES campaigns(id),title TEXT NOT NULL,body TEXT NOT NULL,platform TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','review','approved','scheduled')),scheduled TEXT,updated TEXT NOT NULL);
 CREATE INDEX marketing_product_schedule ON marketing_content(product,scheduled);`,
    `CREATE TABLE brand_kits(product TEXT PRIMARY KEY REFERENCES products(id),color TEXT NOT NULL,typography TEXT NOT NULL,tone TEXT NOT NULL,description TEXT NOT NULL,updated TEXT NOT NULL);
 CREATE TABLE creative_projects(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),title TEXT NOT NULL,format TEXT NOT NULL,script TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'draft',updated TEXT NOT NULL);
 CREATE TABLE creative_scenes(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES creative_projects(id),position INTEGER NOT NULL,title TEXT NOT NULL,narration TEXT NOT NULL,duration INTEGER NOT NULL CHECK(duration BETWEEN 1 AND 600),UNIQUE(project,position));`,
    `CREATE TABLE feedback(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),type TEXT NOT NULL CHECK(type IN ('bug','feature','support','review')),title TEXT NOT NULL,body TEXT NOT NULL,priority TEXT NOT NULL CHECK(priority IN ('low','normal','high','urgent')),status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','triaged','planned','resolved')),source TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL);
 CREATE TABLE feedback_notes(id TEXT PRIMARY KEY,feedback TEXT NOT NULL REFERENCES feedback(id),body TEXT NOT NULL,created TEXT NOT NULL);
 CREATE INDEX feedback_product_status ON feedback(product,status,priority);`,
    `CREATE TABLE intelligence_notes(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),kind TEXT NOT NULL CHECK(kind IN ('research','competitor')),title TEXT NOT NULL,body TEXT NOT NULL,source TEXT NOT NULL,evidence TEXT NOT NULL CHECK(evidence IN ('unverified','verified','estimate','ai')),updated TEXT NOT NULL);
 CREATE TABLE growth_experiments(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),title TEXT NOT NULL,hypothesis TEXT NOT NULL,metric TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'planned',result TEXT NOT NULL DEFAULT '',updated TEXT NOT NULL);
 CREATE INDEX intelligence_product_kind ON intelligence_notes(product,kind);`,
    `CREATE TABLE recurring_expenses(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),name TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),category TEXT NOT NULL,starts TEXT NOT NULL,ends TEXT);
 CREATE TABLE recurring_posts(template TEXT NOT NULL REFERENCES recurring_expenses(id),month TEXT NOT NULL,entry TEXT NOT NULL REFERENCES entries(id),PRIMARY KEY(template,month));
 CREATE TABLE cost_usage(id TEXT PRIMARY KEY,product TEXT REFERENCES products(id),category TEXT NOT NULL,supplier TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),units INTEGER,reference TEXT NOT NULL,date TEXT NOT NULL,UNIQUE(product,reference));
 CREATE UNIQUE INDEX prism_usage_reference ON cost_usage(reference) WHERE product IS NULL;
 CREATE TABLE cost_budgets(scope TEXT NOT NULL,month TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),PRIMARY KEY(scope,month));`,
    `CREATE TABLE ai_conversations(id TEXT PRIMARY KEY,product TEXT REFERENCES products(id),title TEXT NOT NULL,created TEXT NOT NULL);
 CREATE TABLE ai_messages(id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES ai_conversations(id),role TEXT NOT NULL CHECK(role IN ('user','assistant')),body TEXT NOT NULL,created TEXT NOT NULL);
 CREATE TABLE ai_usage(id TEXT PRIMARY KEY,conversation TEXT NOT NULL REFERENCES ai_conversations(id),month TEXT NOT NULL,model TEXT NOT NULL,input_tokens INTEGER,output_tokens INTEGER,cost_micro_usd INTEGER NOT NULL,status TEXT NOT NULL);`,
    `ALTER TABLE integrations ADD COLUMN last_attempt TEXT;
 CREATE TABLE development_snapshots(product TEXT PRIMARY KEY REFERENCES products(id),repository TEXT NOT NULL,synced TEXT NOT NULL,payload TEXT NOT NULL);`,
    `CREATE TABLE media_assets(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),name TEXT NOT NULL,tags TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,bytes INTEGER NOT NULL,data BLOB NOT NULL,created TEXT NOT NULL);
 CREATE INDEX media_product_created ON media_assets(product,created);`,
    `CREATE TABLE workspace_settings(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL);`,
    `CREATE TABLE shared_allocations(cost TEXT NOT NULL REFERENCES cost_usage(id),product TEXT NOT NULL REFERENCES products(id),bps INTEGER NOT NULL CHECK(bps BETWEEN 1 AND 10000),PRIMARY KEY(cost,product));`,
    `CREATE TABLE subscription_records(product TEXT NOT NULL REFERENCES products(id),store TEXT NOT NULL,original_transaction TEXT NOT NULL,tier TEXT NOT NULL,status TEXT NOT NULL,paying INTEGER NOT NULL,expires INTEGER NOT NULL,updated_ms INTEGER NOT NULL,last_event TEXT NOT NULL,PRIMARY KEY(product,store,original_transaction));`,
    `CREATE TABLE audience_contacts(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),email TEXT NOT NULL,name TEXT NOT NULL,tags TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','subscribed','unsubscribed')),created TEXT NOT NULL,UNIQUE(product,email));
 CREATE TABLE consent_events(id TEXT PRIMARY KEY,contact TEXT NOT NULL REFERENCES audience_contacts(id),status TEXT NOT NULL,source TEXT NOT NULL,created TEXT NOT NULL);
 CREATE TABLE email_templates(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),name TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,created TEXT NOT NULL);`,
    `CREATE TABLE campaign_assets(campaign TEXT NOT NULL REFERENCES campaigns(id),asset TEXT NOT NULL REFERENCES media_assets(id),PRIMARY KEY(campaign,asset));
 CREATE TABLE content_revisions(id TEXT PRIMARY KEY,content TEXT NOT NULL REFERENCES marketing_content(id),snapshot TEXT NOT NULL,created TEXT NOT NULL);`,
    `CREATE TABLE subscription_payments(product TEXT NOT NULL REFERENCES products(id),store TEXT NOT NULL,original_transaction TEXT NOT NULL,paying INTEGER NOT NULL,updated_ms INTEGER NOT NULL,last_event TEXT NOT NULL,PRIMARY KEY(product,store,original_transaction));`,
    `CREATE TABLE provider_accounts(
 id TEXT PRIMARY KEY, provider TEXT NOT NULL, label TEXT NOT NULL, credential TEXT NOT NULL,
 minutes INTEGER NOT NULL, due INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
 last_attempt INTEGER, last_success INTEGER, lease_until INTEGER, claim TEXT, error TEXT,
 failures INTEGER NOT NULL DEFAULT 0, remaining INTEGER, UNIQUE(provider,label));
 CREATE TABLE provider_resources(account TEXT NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
 resource TEXT NOT NULL, name TEXT NOT NULL, detail TEXT NOT NULL, available INTEGER NOT NULL, PRIMARY KEY(account,resource));
 CREATE TABLE provider_mappings(account TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,
 PRIMARY KEY(account,scope,resource), FOREIGN KEY(account,resource) REFERENCES provider_resources(account,resource) ON DELETE CASCADE);`,
    `CREATE TABLE timeline_versions(project TEXT NOT NULL REFERENCES creative_projects(id),version INTEGER NOT NULL,document TEXT NOT NULL,created TEXT NOT NULL,PRIMARY KEY(project,version));`,
    `ALTER TABLE integrations ADD COLUMN request_id TEXT;
CREATE TABLE repository_bindings(product TEXT PRIMARY KEY REFERENCES integrations(product) ON DELETE CASCADE,
account TEXT NOT NULL,resource TEXT NOT NULL,
FOREIGN KEY(account,product,resource) REFERENCES provider_mappings(account,scope,resource) ON DELETE CASCADE);
CREATE TRIGGER detach_repository AFTER DELETE ON repository_bindings BEGIN
 DELETE FROM development_snapshots WHERE product=OLD.product;
 DELETE FROM development_events WHERE product=OLD.product;
 DELETE FROM integrations WHERE product=OLD.product;
 UPDATE notifications SET active=0 WHERE key='github:'||OLD.product;
END;`,
    `CREATE TABLE recurring_schedules(template TEXT PRIMARY KEY REFERENCES recurring_expenses(id),next_month TEXT NOT NULL,authorization TEXT NOT NULL);
CREATE INDEX recurring_due ON recurring_schedules(next_month,template);`,
    `CREATE TABLE directory_runs(id TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
revision INTEGER NOT NULL,started INTEGER NOT NULL,finished INTEGER,outcome TEXT NOT NULL,reason TEXT,items INTEGER);
CREATE INDEX directory_run_account ON directory_runs(account,started);`,
    `ALTER TABLE integrations ADD COLUMN refresh_minutes INTEGER NOT NULL DEFAULT 0 CHECK(refresh_minutes IN (0,60,360,1440));`,
    `ALTER TABLE provider_accounts ADD COLUMN blocked_until INTEGER NOT NULL DEFAULT 0;`,
    `ALTER TABLE provider_accounts ADD COLUMN query_after INTEGER NOT NULL DEFAULT 0;
CREATE TABLE posthog_activity(account TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,month TEXT NOT NULL,
attempt INTEGER NOT NULL,claim TEXT UNIQUE,synced INTEGER,error TEXT,people INTEGER,events INTEGER,views INTEGER,
PRIMARY KEY(account,scope,resource,month),
FOREIGN KEY(account,scope,resource) REFERENCES provider_mappings(account,scope,resource) ON DELETE CASCADE);`,
    `ALTER TABLE posthog_activity RENAME TO provider_activity;
ALTER TABLE provider_activity ADD COLUMN metrics TEXT;`,
    `CREATE TABLE report_schedules(id TEXT UNIQUE NOT NULL,account TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,
days INTEGER NOT NULL CHECK(days IN (1,7)),due INTEGER NOT NULL,expires INTEGER NOT NULL,
PRIMARY KEY(account,scope,resource), FOREIGN KEY(account,scope,resource) REFERENCES provider_mappings(account,scope,resource) ON DELETE CASCADE);
CREATE INDEX report_due ON report_schedules(due);`,
    // The ledger gains kinds and optional provider detail. Rows keep their keys.
    `CREATE TABLE ledger_next(product TEXT NOT NULL REFERENCES products(id),event TEXT NOT NULL,transaction_id TEXT NOT NULL,
kind TEXT NOT NULL CHECK(kind IN ('revenue','refund','refund_reversal')),cents INTEGER NOT NULL CHECK(cents>=0),date TEXT NOT NULL,currency TEXT NOT NULL,basis TEXT NOT NULL,
stream TEXT CHECK(stream IN ('subscription','one_time')),item TEXT,store TEXT,country TEXT,commission INTEGER,tax INTEGER,original_currency TEXT,original_amount REAL,
PRIMARY KEY(product,event),UNIQUE(product,transaction_id,kind));
INSERT INTO ledger_next(product,event,transaction_id,kind,cents,date,currency,basis) SELECT product,event,transaction_id,kind,cents,date,currency,basis FROM provider_ledger;
DROP TABLE provider_ledger;
ALTER TABLE ledger_next RENAME TO provider_ledger;
CREATE INDEX ledger_product_date ON provider_ledger(product,date);
CREATE TABLE subscription_events(product TEXT NOT NULL REFERENCES products(id),event TEXT NOT NULL,type TEXT NOT NULL,at INTEGER NOT NULL,
store TEXT NOT NULL,original_transaction TEXT NOT NULL,customer TEXT,plan TEXT NOT NULL,next_plan TEXT,period TEXT,cents INTEGER,
purchased INTEGER,expires INTEGER,country TEXT,reason TEXT,family INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(product,event));
CREATE INDEX subscription_event_time ON subscription_events(product,at);
CREATE TABLE entry_details(entry TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,category TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',
reference TEXT,original_currency TEXT NOT NULL DEFAULT 'USD',original_cents INTEGER NOT NULL,rate REAL NOT NULL DEFAULT 1,rate_source TEXT,campaign TEXT REFERENCES campaigns(id));
CREATE UNIQUE INDEX entry_reference ON entry_details(reference) WHERE reference IS NOT NULL;
CREATE TABLE exchange_rates(currency TEXT NOT NULL,date TEXT NOT NULL,usd REAL NOT NULL CHECK(usd>0),source TEXT NOT NULL,PRIMARY KEY(currency,date));
CREATE TABLE revenue_basis(product TEXT PRIMARY KEY REFERENCES products(id),basis TEXT NOT NULL CHECK(basis IN ('manual','provider')));
CREATE TABLE finance_plan(id INTEGER PRIMARY KEY CHECK(id=1),tax_bps INTEGER NOT NULL CHECK(tax_bps BETWEEN 0 AND 9000),cash INTEGER,cash_date TEXT);
CREATE TABLE bank_lines(id TEXT PRIMARY KEY,account TEXT NOT NULL,date TEXT NOT NULL,description TEXT NOT NULL,cents INTEGER NOT NULL,currency TEXT NOT NULL,
state TEXT NOT NULL DEFAULT 'open' CHECK(state IN ('open','payout','entry','ignored')),target_product TEXT,target TEXT,imported TEXT NOT NULL);
CREATE INDEX bank_state_date ON bank_lines(state,date);`,
    `CREATE TABLE event_mappings(product TEXT NOT NULL REFERENCES products(id),role TEXT NOT NULL CHECK(role IN ('funnel','feature')),position INTEGER NOT NULL,event TEXT NOT NULL,label TEXT NOT NULL,PRIMARY KEY(product,role,event));
CREATE TABLE provider_details(account TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,kind TEXT NOT NULL,month TEXT NOT NULL,attempt INTEGER NOT NULL,synced INTEGER,error TEXT,data TEXT,
PRIMARY KEY(account,scope,resource,kind,month),FOREIGN KEY(account,scope,resource) REFERENCES provider_mappings(account,scope,resource) ON DELETE CASCADE);
CREATE TABLE detail_jobs(id TEXT PRIMARY KEY,account TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,month TEXT NOT NULL,pending TEXT NOT NULL,created INTEGER NOT NULL,finished INTEGER,saved INTEGER NOT NULL DEFAULT 0,failed INTEGER NOT NULL DEFAULT 0,note TEXT,FOREIGN KEY(account,scope,resource) REFERENCES provider_mappings(account,scope,resource) ON DELETE CASCADE);
CREATE UNIQUE INDEX detail_job_open ON detail_jobs(account,scope,resource) WHERE finished IS NULL;
CREATE TABLE detail_schedules(account TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,days INTEGER NOT NULL CHECK(days IN (1,7)),due INTEGER NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(account,scope,resource),FOREIGN KEY(account,scope,resource) REFERENCES provider_mappings(account,scope,resource) ON DELETE CASCADE);
CREATE TABLE feedback_details(feedback TEXT PRIMARY KEY REFERENCES feedback(id) ON DELETE CASCADE,rating INTEGER CHECK(rating BETWEEN 1 AND 5),version TEXT);`,
    `CREATE TABLE campaign_tracking(campaign TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,product TEXT NOT NULL REFERENCES products(id),utm TEXT NOT NULL,UNIQUE(product,utm));
CREATE TABLE campaign_links(id TEXT PRIMARY KEY,campaign TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,url TEXT NOT NULL,source TEXT NOT NULL,medium TEXT NOT NULL,content TEXT,created TEXT NOT NULL);
CREATE TABLE ad_reports(campaign TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,channel TEXT NOT NULL,date TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>=0),impressions INTEGER,clicks INTEGER,conversions INTEGER,PRIMARY KEY(campaign,channel,date));
CREATE TABLE campaign_reviews(id TEXT PRIMARY KEY,campaign TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,result TEXT NOT NULL,next TEXT NOT NULL,created TEXT NOT NULL);`,
    `CREATE TABLE email_senders(product TEXT PRIMARY KEY REFERENCES products(id),name TEXT NOT NULL,address TEXT NOT NULL,postal TEXT NOT NULL);
CREATE TABLE email_hooks(product TEXT PRIMARY KEY REFERENCES products(id),secret TEXT NOT NULL);
CREATE TABLE email_suppressions(product TEXT NOT NULL REFERENCES products(id),key TEXT NOT NULL,reason TEXT NOT NULL,created TEXT NOT NULL,PRIMARY KEY(product,key));
CREATE TABLE emails(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),campaign TEXT REFERENCES campaigns(id),kind TEXT NOT NULL CHECK(kind IN ('campaign','welcome','reengage')),name TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,
segment TEXT NOT NULL,days INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','approved','finished','stopped')),approved INTEGER,starts INTEGER,fingerprint TEXT,created TEXT NOT NULL);
CREATE TABLE email_deliveries(id TEXT PRIMARY KEY,email TEXT NOT NULL REFERENCES emails(id),contact TEXT NOT NULL REFERENCES audience_contacts(id),
status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','sent','delivered','bounced','complained','failed','skipped','unknown')),due INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
first_attempt INTEGER,attempt INTEGER,provider TEXT UNIQUE,sent INTEGER,opened INTEGER,clicked INTEGER,reason TEXT,UNIQUE(email,contact));
CREATE INDEX email_delivery_due ON email_deliveries(status,due);
CREATE TABLE email_receipts(product TEXT NOT NULL,id TEXT NOT NULL,received INTEGER NOT NULL,PRIMARY KEY(product,id));`,
    `CREATE TABLE social_accounts(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),platform TEXT NOT NULL CHECK(platform IN ('youtube','instagram','tiktok')),external TEXT NOT NULL,name TEXT NOT NULL,credential TEXT NOT NULL,error TEXT,created TEXT NOT NULL,UNIQUE(product,platform,external));
CREATE TABLE publications(id TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),account TEXT NOT NULL REFERENCES social_accounts(id),content TEXT NOT NULL REFERENCES marketing_content(id),
title TEXT NOT NULL,caption TEXT NOT NULL,settings TEXT NOT NULL,file TEXT NOT NULL UNIQUE,bytes INTEGER NOT NULL,hash TEXT NOT NULL,
status TEXT NOT NULL DEFAULT 'scheduled' CHECK(status IN ('scheduled','uploading','processing','published','failed','cancelled','unknown')),state TEXT,due INTEGER NOT NULL,claimed INTEGER,attempts INTEGER NOT NULL DEFAULT 0,
external TEXT,url TEXT,note TEXT,created INTEGER NOT NULL,finished INTEGER);
CREATE INDEX publication_due ON publications(status,due);`,
    `ALTER TABLE subscription_events ADD COLUMN entitlements TEXT;
CREATE TABLE goals(id TEXT PRIMARY KEY,product TEXT REFERENCES products(id),name TEXT NOT NULL,metric TEXT NOT NULL,unit TEXT NOT NULL CHECK(unit IN ('usd','n','pct')),lower INTEGER NOT NULL,baseline REAL,target REAL NOT NULL,starts TEXT NOT NULL,ends TEXT,cadence TEXT NOT NULL CHECK(cadence IN ('once','monthly','quarterly','annual')),archived INTEGER,created INTEGER NOT NULL,updated INTEGER NOT NULL,checked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE goal_checkins(goal TEXT NOT NULL REFERENCES goals(id),date TEXT NOT NULL,value REAL NOT NULL,PRIMARY KEY(goal,date));
CREATE TABLE goal_results(goal TEXT NOT NULL REFERENCES goals(id),starts TEXT NOT NULL,ends TEXT NOT NULL,target REAL NOT NULL,value REAL,outcome TEXT NOT NULL,reached INTEGER,updated INTEGER NOT NULL,PRIMARY KEY(goal,starts));
CREATE TABLE briefing_schedules(id TEXT PRIMARY KEY,product TEXT REFERENCES products(id),cadence TEXT NOT NULL,weekday INTEGER NOT NULL,hour INTEGER NOT NULL,zone TEXT NOT NULL,include TEXT NOT NULL,next INTEGER NOT NULL,last INTEGER,retry INTEGER NOT NULL DEFAULT 0,error TEXT,created INTEGER NOT NULL);
CREATE UNIQUE INDEX briefing_schedule_scope ON briefing_schedules(COALESCE(product,''),cadence);
CREATE TABLE briefings(id TEXT PRIMARY KEY,key TEXT NOT NULL UNIQUE,schedule TEXT REFERENCES briefing_schedules(id) ON DELETE SET NULL,product TEXT REFERENCES products(id),cadence TEXT NOT NULL,starts TEXT NOT NULL,ends TEXT NOT NULL,zone TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,read INTEGER NOT NULL DEFAULT 0);
CREATE INDEX briefing_created ON briefings(created);
DROP TRIGGER detach_repository;
CREATE TABLE notifications_next(key TEXT PRIMARY KEY,product TEXT REFERENCES products(id),severity TEXT NOT NULL,title TEXT NOT NULL,created TEXT NOT NULL,updated TEXT NOT NULL,read INTEGER NOT NULL DEFAULT 0,dismissed INTEGER NOT NULL DEFAULT 0,active INTEGER NOT NULL DEFAULT 1);
INSERT INTO notifications_next(key,product,severity,title,created,updated,read,dismissed,active) SELECT key,product,severity,title,created,updated,read,dismissed,active FROM notifications;
DROP TABLE notifications;ALTER TABLE notifications_next RENAME TO notifications;
CREATE INDEX notification_product_updated ON notifications(product,updated);
CREATE TRIGGER detach_repository AFTER DELETE ON repository_bindings BEGIN
 DELETE FROM development_snapshots WHERE product=OLD.product;
 DELETE FROM development_events WHERE product=OLD.product;
 DELETE FROM integrations WHERE product=OLD.product;
 UPDATE notifications SET active=0 WHERE key='github:'||OLD.product;
END;`,
    // A sale can be refunded more than once, so only sales stay unique.
    `CREATE TABLE ledger_next(product TEXT NOT NULL REFERENCES products(id),event TEXT NOT NULL,transaction_id TEXT NOT NULL,
kind TEXT NOT NULL CHECK(kind IN ('revenue','refund','refund_reversal')),cents INTEGER NOT NULL CHECK(cents>=0),date TEXT NOT NULL,currency TEXT NOT NULL,basis TEXT NOT NULL,
stream TEXT CHECK(stream IN ('subscription','one_time')),item TEXT,store TEXT,country TEXT,commission INTEGER,tax INTEGER,original_currency TEXT,original_amount REAL,
PRIMARY KEY(product,event));
INSERT INTO ledger_next SELECT product,event,transaction_id,kind,cents,date,currency,basis,stream,item,store,country,commission,tax,original_currency,original_amount FROM provider_ledger;
DROP TABLE provider_ledger;
ALTER TABLE ledger_next RENAME TO provider_ledger;
CREATE INDEX ledger_product_date ON provider_ledger(product,date);
CREATE INDEX ledger_transaction ON provider_ledger(product,transaction_id);
CREATE UNIQUE INDEX ledger_sale ON provider_ledger(product,transaction_id) WHERE kind='revenue';
ALTER TABLE subscription_events ADD COLUMN grace INTEGER;
CREATE INDEX bank_line_target ON bank_lines(target_product,target) WHERE state='payout';`,
    // Links in earlier emails still opt a removed contact out. No address is kept.
    `CREATE TABLE email_erased(contact TEXT PRIMARY KEY,product TEXT NOT NULL REFERENCES products(id),key TEXT NOT NULL);`,
    `CREATE TABLE goal_results_new(goal TEXT NOT NULL REFERENCES goals(id),starts TEXT NOT NULL,ends TEXT NOT NULL,target REAL NOT NULL,value REAL,outcome TEXT NOT NULL,reached INTEGER,updated INTEGER NOT NULL,baseline REAL,PRIMARY KEY(goal,starts,ends));
INSERT INTO goal_results_new SELECT goal,starts,ends,target,value,outcome,reached,updated,NULL FROM goal_results;
DROP TABLE goal_results;
ALTER TABLE goal_results_new RENAME TO goal_results;`,
  ];
  const applied = new Set(
    db
      .prepare("SELECT version FROM schema_migrations")
      .all()
      .map((r) => r.version),
  );
  if (migrations.every((_, i) => applied.has(i + 1))) return;
  // One transaction, so a failed upgrade leaves the previous version intact
  // and a new workspace waits for the disk once instead of per migration.
  db.exec("BEGIN IMMEDIATE");
  try {
    migrations.forEach((sql, i) => {
      if (
        db.prepare("SELECT 1 FROM schema_migrations WHERE version=?").get(i + 1)
      )
        return;
      db.exec(sql);
      db.prepare("INSERT INTO schema_migrations VALUES (?,?)").run(
        i + 1,
        new Date().toISOString(),
      );
    });
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
