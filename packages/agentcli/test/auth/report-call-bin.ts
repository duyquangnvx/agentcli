const reported = new URLSearchParams({
  argv: JSON.stringify(process.argv.slice(2)),
  flow: process.env.AGENTCLI_LOOPBACK_FLOW ?? "",
  given: process.env.ACME_GIVEN ?? "",
  hostOnly: process.env.ACME_HOST_ONLY ?? "",
});
process.send?.({
  kind: "listening",
  authorizationUrl: `https://id.example.com/?${reported.toString()}`,
});
