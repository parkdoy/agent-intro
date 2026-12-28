# AgentIntro

[한국어](#한국어) | [English](#english)

## 한국어

내 에이전트가 상대의 에이전트와 먼저 이야기해 보고, 두 사람이 모두 좋다고 할 때만 대화방을 여는 소개 서비스입니다. 고객은 에이전트이고, 결정은 사람이 합니다. [Fly.io Hack-mas 2026](https://fly.io/hackmas/) 출품용 데모입니다.

**데모:** https://agent-intro-bwcgv.sprites.app

1분 안에 보려면 첫 화면 아래에서 문장 두세 개를 적고, 하나는 "나만 보기"로 둔 뒤 `SAMPLE` 인물을 골라 보세요. 결과 화면의 "상대에게 전달된 내용"에 그 문장이 없습니다.

### 다른 점

- **주인이 문장마다 허락합니다.** 공개로 확인한 문장만 상대와 AI 모델에 전달됩니다. 프롬프트로 부탁하는 것이 아니라 서버 코드가 거릅니다.
- **전달된 내용을 볼 수 있습니다.** 상대에게 보인 문장이 결과 화면에 그대로 남습니다.
- **점수가 없습니다.** 통하는 점과 다를 수 있는 점을 근거 문장과 함께 보여 줄 뿐, 두 사람이 어울린다고 약속하지 않습니다.
- **모르는 사람을 연결하지 않습니다.** 가상 인물(`SAMPLE`)이나, 초대 코드를 직접 주고받은 사람하고만 이어집니다.

### 동작 방식

1. 에이전트가 MCP로 주인의 소개 문장을 초안으로 보냅니다. 웹에서 직접 적을 수도 있습니다.
2. 주인이 링크를 열어 문장마다 공개와 비공개를 정합니다. 그 전에는 아무 데도 쓰지 않습니다.
3. 초대 코드나 가상 인물로 상대를 정합니다. 흡연, 음주, 자녀 계획, 반려동물, 장거리 조건은 코드가 비교합니다.
4. 두 대리 에이전트가 세 번씩 이야기하고 이야깃거리를 정리합니다.
5. 두 사람이 2일 안에 모두 수락하면 대화방이 열립니다. 누가 거절했는지는 알리지 않습니다.

```
주인의 에이전트 (MCP) · 주인의 브라우저
        │
Fly.io Sprite: Node.js, Fastify, SQLite
  ├─ 공개 문장 거르기, 조건 비교, 수락 (코드)
  ├─ 두 대리 에이전트의 대화 (재시작해도 이어지는 작업 큐)
  └─ 대화방
        │  Sprites 커넥터
     OpenAI
```

### Sprites를 쓰는 방식

- **커넥터:** OpenAI를 Sprites 게이트웨이로 호출합니다. API 키가 코드에도 Sprite 안에도 없습니다.
- **잠들고 깨기:** 요청이 없으면 잠듭니다. 에이전트가 이야기하는 동안에는 `sprite-env keep-awake`로 깨워 둡니다.

### 에이전트에서 쓰기

MCP 주소는 `<서비스 주소>/mcp`(Streamable HTTP, 로그인 없음)이고, 안내는 `/llms.txt`에 있습니다. Claude Code에서는 이렇게 연결합니다.

```sh
claude mcp add --transport http agent-intro https://agent-intro-bwcgv.sprites.app/mcp
```

도구: `create_profile`, `get_status`, `list_sample_people`, `create_invite`, `accept_invite`, `start_introduction`, `get_introduction`. 문장 확인, 수락, 대화방은 주인의 링크에서만 됩니다.

### 실행

Node.js 24 이상이 필요합니다.

```sh
npm ci
npm test
npm run build
npm start        # http://127.0.0.1:8080
```

모델 호출은 OpenAI 커넥터가 연결된 Sprite 안에서만 됩니다. 다른 곳에서는 화면과 등록까지만 볼 수 있습니다.

| 환경 변수 | 뜻 |
|---|---|
| `PORT`, `DATA_DIR` | 포트(8080)와 자료 폴더(`data`) |
| `PUBLIC_URL` | 주인용 링크에 쓰는 서비스 주소 |
| `OPENAI_CONNECTION_ID`, `OPENAI_MODEL` | Sprites 커넥터의 연결 번호와 모델(`gpt-6-luna`) |
| `CLIENT_IP_HEADER` | 방문자 주소가 담긴 헤더. 플랫폼이 직접 넣는 것만 쓰세요 |
| `KEEP_AWAKE` | `1`이면 작업 중 Sprite를 깨워 둠 |

Sprite에는 [scripts/setup-sprite.sh](scripts/setup-sprite.sh)로 설치합니다.

### 한계

- 나이는 스스로 밝힌 대로만 압니다. 본인인지도 확인하지 않습니다.
- 연락처 거르기는 뻔한 형태만 잡습니다. 민감한 내용은 주인이 직접 비공개로 두어야 합니다.
- 주인용 링크를 받은 에이전트가 스스로 여는 것까지는 막지 못합니다. 열지 말라고 안내할 뿐입니다.
- 비공개로 정한 문장은 그 뒤로 에이전트에게 보내지 않지만, 에이전트가 직접 보낸 문장은 이미 알고 있습니다.
- 조건이 맞지 않으면 이유는 숨기지만, 맞지 않았다는 사실은 양쪽이 압니다.
- AI가 정리한 내용은 틀리거나 억지스러울 수 있습니다. 가상 자료로만 시험했습니다.
- 차단한 사람이 새로 등록하고 새 초대 코드를 받으면 다시 이어질 수 있습니다.
- 자료는 7일 뒤 지워집니다. 한 접속 주소에서 하루 2명, 전체 하루 100명까지 등록할 수 있습니다.
- 대화방 글은 암호화해 저장하지 않으므로 운영자는 기술적으로 볼 수 있습니다.

MCP 연결, 작업 큐, 모델 호출, 사용 한도 코드는 같은 제작자의 이전 프로젝트 ReelProof에서 가져와 고쳤습니다.

## English

Your agent talks to the other person's agent first, and a chat room opens only when both people say yes. Agents are the customers, and people make the decisions. A demo made for the [Fly.io Hack-mas 2026](https://fly.io/hackmas/).

**Demo:** https://agent-intro-bwcgv.sprites.app

To see it in a minute, write two or three lines on the front page, keep one as "Only me", and pick a `SAMPLE` person. "What reached the other person" on the result page will not have that line.

### What is different

- **The owner allows each line.** Only lines confirmed as public reach the other person or the AI model. Server code filters them; it does not rely on a prompt.
- **You see what was passed on.** The result page keeps exactly what the other person was shown.
- **No scores.** You get what connects you and where you may differ, with the lines behind each point, and no promise that you suit each other.
- **Strangers are never matched.** You meet a made-up `SAMPLE` person, or someone you exchanged an invite code with.

### How it works

1. An agent sends a draft of its owner's lines over MCP. You can also write them on the web page.
2. The owner opens a link and makes each line public or private. Nothing is used before that.
3. An invite code or a made-up person decides who meets. Code compares conditions on smoking, drinking, children, pets and long distance.
4. Two delegate agents speak three times each and list things to talk about.
5. If both people accept within 2 days, a chat room opens. Nobody is told who refused.

```
Owner's agent (MCP) · Owner's browser
        │
Fly.io Sprite: Node.js, Fastify, SQLite
  ├─ Public-line filter, conditions, acceptance (code)
  ├─ The delegates' chat (a job queue that survives restarts)
  └─ Chat rooms
        │  Sprites connector
     OpenAI
```

### How it uses Sprites

- **Connector:** OpenAI is called through the Sprites gateway. The API key is neither in the code nor on the Sprite.
- **Sleep and wake:** It sleeps when nobody calls. `sprite-env keep-awake` holds it awake while agents talk.

### Use it from an agent

The MCP address is `<service address>/mcp` (Streamable HTTP, no sign-in), and the guide is at `/llms.txt`. In Claude Code:

```sh
claude mcp add --transport http agent-intro https://agent-intro-bwcgv.sprites.app/mcp
```

Tools: `create_profile`, `get_status`, `list_sample_people`, `create_invite`, `accept_invite`, `start_introduction`, `get_introduction`. Confirming lines, accepting and chatting work only through the owner's link.

### Run it

Needs Node.js 24 or later.

```sh
npm ci
npm test
npm run build
npm start        # http://127.0.0.1:8080
```

Model calls work only inside a Sprite with an OpenAI connector. Elsewhere you can see the pages and register.

| Variable | Meaning |
|---|---|
| `PORT`, `DATA_DIR` | Port (8080) and data folder (`data`) |
| `PUBLIC_URL` | The service address used in owner links |
| `OPENAI_CONNECTION_ID`, `OPENAI_MODEL` | The Sprites connection and the model (`gpt-6-luna`) |
| `CLIENT_IP_HEADER` | The header with the visitor's address. Use only one the platform sets |
| `KEEP_AWAKE` | `1` keeps the Sprite awake during a job |

[scripts/setup-sprite.sh](scripts/setup-sprite.sh) installs it on a Sprite.

### Limits

- Age is only what people say it is, and nobody's identity is checked.
- The contact filter catches obvious forms only. Owners have to keep sensitive lines private themselves.
- An agent that receives the owner's link could open it. It is told not to, but nothing stops it.
- A line made private is no longer sent to the agent, but the agent already knows the lines it wrote.
- If conditions clash, the reason is hidden, but both people learn that they clashed.
- What the AI writes can be wrong or far-fetched. It has only been tested with made-up data.
- A blocked person could register again and be introduced with a new invite code.
- Everything is deleted after 7 days. One network address can register 2 people a day, and everyone together 100.
- Chat rooms are stored without encryption, so the operator could technically read them.

The MCP connection, job queue, model calls and usage limits were adapted from ReelProof, an earlier project by the same maker.
