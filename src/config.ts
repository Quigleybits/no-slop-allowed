// Every model the harness uses, in one place. All of them run on a single FAL_KEY.
export const MODELS = {
  brain: process.env.BRAIN_MODEL ?? "anthropic/claude-opus-5.5", // research synthesis, concepts, judge, scripts, vision QC
  fast: process.env.FAST_MODEL ?? "anthropic/claude-sonnet-5.5", // keyframe picks, clip QC, JSON repair
  video: process.env.VIDEO_JUDGE_MODEL ?? "google/gemini-3.1-pro-preview", // watches the final cut
};

export const FAL = {
  textToImage: "bytedance/seedream/v5.5/text-to-image",
  editImage: "fal-ai/nano-banana-pro/edit", // keyframes that must match the real product / same creator
  talking: "fal-ai/veo3.1/fast/image-to-video", // creator speaks the line, native lip-synced audio
  // b-roll on Veo 3.1 Fast too: measured ~40s per clip vs ~4.5 min for Kling 4 (fal request log, 11-28)
  broll: process.env.BROLL_MODEL ?? "fal-ai/veo3.1/fast/image-to-video",
  tts: "fal-ai/elevenlabs/tts/eleven-v3",
  // Talking heads: a natural ElevenLabs voice per cast member, then HeyGen Avatar 6 lip-syncs the keyframe to it.
  // TALKING_ENGINE=veo switches back to Veo's native speech (faster, worse lip sync and voices).
  avatar: process.env.AVATAR_MODEL ?? "heygen/avatar-6/turbo/image-to-video",
  music: "elevenlabs/music/v2.5",
};

export const BUDGET = {
  runMinutes: Number(process.env.RUN_MINUTES ?? 14), // hidden briefs: 20 min window, all briefs in parallel
  conceptRounds: 2, // concept → judge → (revise) loop
  planRounds: 2, // shot plan → judge → (revise) loop
  keyframeOptions: Number(process.env.KEYFRAME_OPTIONS ?? 1), // keyframes per shot (QC retries bad ones); raise when fal slots allow
  lookOptions: Number(process.env.LOOK_OPTIONS ?? 2), // candidate look frames; a vision judge picks the one that sets the film's style
  maxMotionShots: Number(process.env.MAX_MOTION_SHOTS ?? 4), // talking + broll clips per video (the slow, slot-hungry jobs)
  passScore: 7.5, // judge threshold out of 10: "good enough to ship"
  redoBelow: 6.5, // only spend time on another loop round when the best option scores below this
};

export const FEMALE_VOICES = ["Rachel", "Aria", "Sarah", "Laura", "Charlotte", "Alice", "Matilda", "Jessica", "Lily"];
export const MALE_VOICES = ["Liam", "Will", "Chris", "Eric", "Brian", "Daniel", "Callum", "Charlie", "George", "Roger", "Bill"];
export const ELEVEN_VOICES = [
  "Rachel", "Aria", "Sarah", "Laura", "Charlotte", "Alice", "Matilda", "Jessica", "Lily",
  "Roger", "Charlie", "George", "Callum", "River", "Liam", "Will", "Eric", "Chris", "Brian", "Daniel", "Bill",
];
