// In the original Muse version of the game, this file embeds a snapshot of
// the full source code so it can be viewed/downloaded from the in-game
// Source Code screen. In this downloadable Cloudflare package it is a
// small stub — you already have the real files on disk.

export interface SourceFile {
  path: string;
  description: string;
  content: string;
}

export const SOURCE_FILES: SourceFile[] = [
  {
    path: "README.md",
    description: "How this Cloudflare deployment works and how to redeploy it.",
    content: [
      "# Track Dash Multiplayer (Cloudflare)",
      "",
      "This copy of the game is running on Cloudflare: one Worker serves the",
      "game and the multiplayer API, with one Durable Object per race room.",
      "",
      "To change the game, edit the source files in this project and run:",
      "",
      "    npm run deploy",
      "",
      "Single Player, profile, coins and skins live in each player's browser",
      "(localStorage). Multiplayer room codes sync through the Worker at",
      "/api/game — see worker/index.mjs and README.md in the project root.",
    ].join("\n"),
  },
];
