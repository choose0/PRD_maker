# PRD 회의실

Claude와 Gemini가 부서 역할로 토론하고, 내가 쟁점을 하나씩 결정해 PRD를 만드는 로컬 앱.

## 필요한 것

Windows, Node.js 24 이상, Edge, 로그인된 `claude`와 `agy` CLI. 외부 패키지는 없다.

## 실행

```powershell
powershell -ExecutionPolicy Bypass -File install-shortcut.ps1   # 바탕화면 아이콘 만들기 (한 번)
```

바탕화면의 **PRD 회의실**을 누른다. 창을 모두 닫으면 서버는 약 60초 뒤 스스로 꺼진다.
터미널에서는 `npm start` 후 http://127.0.0.1:4317 을 연다.

## 쓰는 법

1. `+ 새 PRD`를 누르고 만들고 싶은 것을 적는다. 텍스트 파일과 이미지를 함께 올릴 수 있다.
2. 진행자가 쟁점을 꺼내면 의견을 듣고 대답한다. `@재무팀`처럼 한 부서만 부를 수 있다.
3. `결정`을 누르면 결정문을 보여준다. `맞아요`를 눌러야 저장된다.
4. `PRD 만들기`를 누르면 Gemini가 쓰고 Claude가 대조한다.

## 저장 위치

`data/<채팅방 id>/` 아래에 `room.json`(대화와 결정), `files/`(첨부), `PRD.md`. git에는 올리지 않는다.

## 바꾸기

- 모델과 부서 지침: `src/roles.js`
- 대화와 첨부 내용은 Anthropic과 Google에 전송된다.
- Gemini는 파일, 명령, 웹 접근을 모두 막고 실행한다(`src/ai/gemini.js`). 이 PC의 `agy` 전역 설정은 바꾸지 않는다.

## 시험

```powershell
npm test        # 가짜 AI, 사용량 없음
npm run live    # 실제 AI, 사용량 있음
```
