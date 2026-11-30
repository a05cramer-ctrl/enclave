// ENCLAVE public config. Everything here is PUBLIC. No secrets ever go in this file.
window.ENCLAVE_CFG = {
  // Public address that receives the 0.5% fee (used to buy & burn $ENCLAVE).
  // Empty = the app refuses to arm rules.
  FEE_WALLET: "",

  // Ticker shown in copy.
  TICKER: "$ENCLAVE",

  // Optional: force a WebLLM model id. Empty = Qwen2.5-1.5B-Instruct (q4f16 if the GPU has shader-f16, else q4f32).
  MODEL_ID: "",

  // Used only when /api/rpc isn't configured (no HELIUS_API_KEY). Public, rate-limited.
  RPC_FALLBACK: "https://api.mainnet-beta.solana.com",

  // Site links. Empty = hidden.
  CA: "6B97oYnyFaKFf4fJ1uU6EhLks2qeXdn77UMzgUMdpump",     // $ENCLAVE mint address
  X: "https://x.com/enclaveaisol",      // https://x.com/...
  BUY: "https://pump.fun/coin/6B97oYnyFaKFf4fJ1uU6EhLks2qeXdn77UMzgUMdpump",    // https://pump.fun/coin/<CA>
  CHART: "https://gmgn.ai/sol/token/6B97oYnyFaKFf4fJ1uU6EhLks2qeXdn77UMzgUMdpump",  // https://dexscreener.com/solana/<CA>

  // Extra program ids the tx inspector may sign for (advanced; leave empty).
  EXTRA_PROGRAMS: [],
};
