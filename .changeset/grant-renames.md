---
"@duyquangnvx/agentcli": minor
---

**Breaking:** `rfc8628()` is `deviceGrant()` and `rfc8252()` is `loopbackGrant()`; their option types are `DeviceGrantOptions` and `LoopbackGrantOptions`, and the metadata types `DeviceMetadata` (was `OAuthMetadata`) and `LoopbackMetadata` (was `Rfc8252Metadata`). Rename the imports; the options are unchanged.
