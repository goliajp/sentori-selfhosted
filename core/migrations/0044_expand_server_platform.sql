-- Server-side services report as platform 'server'. Each service is an app of
-- its project, named by the service, so apps also accept platform 'server' and
-- kind 'service'. Existing rows already satisfy the wider checks.
-- expand-waiver: constraint_changed events.events_platform_check -- only widens the allowed values; an older server never writes 'server' and reads platform as text
-- expand-waiver: constraint_changed apps.apps_platform_check -- only widens the allowed values; an older server never writes 'server' and reads platform as text
-- expand-waiver: constraint_changed apps.apps_kind_check -- only widens the allowed values; an older server never writes 'service' and reads kind as text
ALTER TABLE events DROP CONSTRAINT events_platform_check;
ALTER TABLE events ADD CONSTRAINT events_platform_check
    CHECK (platform IN ('javascript', 'ios', 'android', 'web', 'weapp', 'server', 'unknown'));

ALTER TABLE apps DROP CONSTRAINT apps_platform_check;
ALTER TABLE apps ADD CONSTRAINT apps_platform_check
    CHECK (platform IN ('ios', 'android', 'javascript', 'web', 'weapp', 'server', 'unknown'));

ALTER TABLE apps DROP CONSTRAINT apps_kind_check;
ALTER TABLE apps ADD CONSTRAINT apps_kind_check
    CHECK (kind IN ('ios', 'android', 'webapi', 'webapp', 'weapp', 'service', 'unknown'));
