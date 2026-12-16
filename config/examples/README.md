# Descriptive Configuration Examples

These JSON files describe intended configuration objects for the builder. They are **not** accepted Pi, ahpd, MCP, Docker Compose or application configuration files.

The builder must implement and validate the real project configuration schemas, then generate appropriate runtime examples and adapters.

- platform-intent.example.json records placement and construction defaults.
- team-presets.example.json records required user-facing team behavior.
- resource-profile-intents.example.json records model/resource policy separation.

The research model catalog remains the source of candidate metadata. Unknown revisions, hashes and runtime measurements must remain unresolved until verified. No example enables a live model, provisions a GPU or authorizes a server connection.

