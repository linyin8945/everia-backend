# Background task protocol v1

All operations require the existing Worker runtime EVERIA_SECRET bearer credential. The Worker routes requests to one SQLite Durable Object per device/conversation, using only explicitly supplied IDs. Do not put model keys into URLs.

- GET /v1/roles/{device}/{role}/state: status and completed result (never provider headers or pending input).
- POST .../manual: {revision,id,request:{provider,url,headers,body}}. The revision is a strictly increasing integer per device/role. The same outstanding task ID/revision is idempotent. The HTTP reply acknowledges a durable task, not generated content.
- POST .../schedule: {revision,mode:"auto"|"interval",intervalMs,nextAt,expiresAt,request}. Authorization expires within seven days. Snapshot is prepared by the existing chat frontend. Auto mode uses model nextCheckAt; interval mode uses user's interval. A visible proactive message pauses the schedule until fresh context is synced.
- POST .../cancel: {revision} with a strictly newer revision; clears task and schedule, invalidates late results. A model request already accepted by its provider may still incur cost.
- POST .../ack: {revision,id}; removes terminal result only after durable local delivery. New revision required for subsequent work.

A running request interrupted by a runtime restart is marked interrupted, never automatically replayed. Model response and input size caps are prototype constraints (600KB prepared request, 300KB response). Background stream is disabled. Proactive actions are stripped; never execute local wallet/phone/order operations in the Worker. Raw manual result is for the existing frontend parser. No telemetry or model keys in logs.

The integration is an alpha release. Test with your own Worker; live provider compatibility and cross-device coordination are not guaranteed. Push and Docker are not implemented. Terminal results expire after seven days.
