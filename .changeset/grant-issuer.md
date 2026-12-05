---
"@duyquangnvx/agentcli": minor
---

`DeviceGrant` and `LoopbackGrant` take an optional `issuer`: a Grant that discovers its endpoints sets it, and its Server is then the issuer, path included, in place of `server`'s origin; one with a query or fragment fails the call as `INTERNAL`. A Grant without `issuer` keeps `server`'s origin as its Server, whatever path `server` has, so its sign-ins stay where they were.
