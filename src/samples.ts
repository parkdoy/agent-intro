import type { Facts, Musts, Profile } from "./profile.js";

export interface Sample {
  id: string;
  nickname: { ko: string; en: string };
  looking_for: Profile["looking_for"];
  facts: Facts;
  musts: Musts;
  lines: { ko: string; en: string }[];
}

/** Made-up people. None of them is based on a real person. */
export const samples: Sample[] = [
  {
    id: "sample-haneul", nickname: { ko: "SAMPLE 하늘", en: "SAMPLE Haneul" }, looking_for: "long_term",
    facts: { smoking: "no", drinking: "sometimes", children: "undecided", pets: "have", long_distance: "not_fine" }, musts: { smoking: ["no"], pets: ["have", "fine"] },
    lines: [
      { ko: "주말 아침마다 동네 산을 오르고 내려와서 국수를 먹어요.", en: "I climb the hill near my home every weekend morning, then eat noodles." },
      { ko: "나이 많은 강아지와 둘이 살아요.", en: "I live with my old dog." },
      { ko: "답장은 느리지만 만나면 말이 많아요.", en: "I am slow to reply but talk a lot in person." },
      { ko: "계획 없이 떠난 여행이 늘 더 기억에 남았어요.", en: "The trips I remember best are the ones I never planned." },
    ],
  },
  {
    id: "sample-jiwoo", nickname: { ko: "SAMPLE 지우", en: "SAMPLE Jiwoo" }, looking_for: "dating",
    facts: { smoking: "no", drinking: "often", children: "do_not_want", pets: "fine", long_distance: "fine" }, musts: { children: ["do_not_want", "undecided"] },
    lines: [
      { ko: "작은 공연장을 찾아다니고 혼자서도 잘 가요.", en: "I go to small concert venues, often alone." },
      { ko: "밤에 일하는 날이 많아서 늦은 저녁 약속이 편해요.", en: "I often work at night, so late dinners suit me." },
      { ko: "요리는 못하지만 맛집 지도는 열심히 만들어요.", en: "I cannot cook, but I keep a careful map of places to eat." },
      { ko: "서운한 일은 그날 말하는 편이에요.", en: "If something bothers me, I say so the same day." },
    ],
  },
  {
    id: "sample-seojun", nickname: { ko: "SAMPLE 서준", en: "SAMPLE Seojun" }, looking_for: "friends_first",
    facts: { smoking: "no", drinking: "no", children: "want", pets: "cannot", long_distance: "fine" }, musts: { smoking: ["no", "sometimes"] },
    lines: [
      { ko: "보드게임을 모으고 규칙 설명을 좋아해요.", en: "I collect board games and enjoy explaining the rules." },
      { ko: "친해지는 데 시간이 걸려서 천천히 알아가고 싶어요.", en: "It takes me time to open up, so I would like to go slowly." },
      { ko: "조용한 카페에서 각자 책 읽는 시간이 좋아요.", en: "I like reading side by side in a quiet cafe." },
      { ko: "동물 털 알레르기 때문에 반려동물과 살기는 어려워요.", en: "I cannot live with animals because of their fur." },
    ],
  },
  {
    id: "sample-minseo", nickname: { ko: "SAMPLE 민서", en: "SAMPLE Minseo" }, looking_for: "long_term",
    facts: { smoking: "sometimes", drinking: "sometimes", children: "want", pets: "fine", long_distance: "not_fine" }, musts: { long_distance: ["not_fine"] },
    lines: [
      { ko: "빵 굽는 게 취미라 주변 사람이 늘 빵을 받아 가요.", en: "I bake as a hobby, and my friends always go home with bread." },
      { ko: "가족과 저녁 먹는 날을 중요하게 생각해요.", en: "Dinner with my family matters to me." },
      { ko: "일정을 미리 정해 두면 마음이 편해요.", en: "I feel at ease when plans are made ahead." },
      { ko: "오래된 영화를 자막 없이 보는 연습을 하고 있어요.", en: "I am learning to watch old films without subtitles." },
    ],
  },
  {
    id: "sample-doyun", nickname: { ko: "SAMPLE 도윤", en: "SAMPLE Doyun" }, looking_for: "dating",
    facts: { smoking: "no", drinking: "sometimes", children: "undecided", pets: "have", long_distance: "fine" }, musts: {},
    lines: [
      { ko: "자전거로 출퇴근하고 비 오는 날은 걸어요.", en: "I cycle to work, and walk when it rains." },
      { ko: "고양이 두 마리가 제 의자를 차지했어요.", en: "Two cats have taken over my chair." },
      { ko: "새로운 언어를 배우다 자주 그만두지만 또 시작해요.", en: "I keep starting new languages, quitting, and starting again." },
      { ko: "농담으로 어색함을 넘기려다 더 어색해질 때가 있어요.", en: "I joke to break the ice, and sometimes make it worse." },
    ],
  },
  {
    id: "sample-yuna", nickname: { ko: "SAMPLE 유나", en: "SAMPLE Yuna" }, looking_for: "friends_first",
    facts: { smoking: "no", drinking: "no", children: "do_not_want", pets: "fine", long_distance: "fine" }, musts: { drinking: ["no", "sometimes"] },
    lines: [
      { ko: "새벽 수영을 하고 하루를 일찍 끝내요.", en: "I swim at dawn and end my day early." },
      { ko: "식물을 잘 키우지만 이름은 못 외워요.", en: "I am good with plants but never remember their names." },
      { ko: "여럿이 모이는 자리보다 둘이 걷는 게 편해요.", en: "I prefer a walk for two to a large group." },
      { ko: "요즘은 손편지를 다시 쓰고 있어요.", en: "Lately I have been writing letters by hand again." },
    ],
  },
];

/** A sample goes through disclose() like everyone else. */
export const sampleProfile = (sample: Sample, locale: "ko" | "en") => ({
  nickname: sample.nickname[locale],
  looking_for: sample.looking_for,
  confirmed: true,
  lines: sample.lines.map((line) => ({ text: line[locale], visibility: "public" as const })),
});
