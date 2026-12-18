// Read aloud with voices installed on the device. As in the app, online voices
// are never used, so the text of a PDF is never sent anywhere.
import { sentences } from './textindex.js';

export const synth = window.speechSynthesis;

export function offlineVoices() {
  return (synth?.getVoices() ?? []).filter((v) => v.localService);
}

export function whenVoicesReady() {
  if (!synth) return Promise.resolve([]);
  if (synth.getVoices().length) return Promise.resolve(offlineVoices());
  return new Promise((resolve) => {
    const done = () => resolve(offlineVoices());
    synth.addEventListener('voiceschanged', done, { once: true });
    setTimeout(done, 1500);
  });
}

export class ReadAloud {
  /**
   * @param {{getText:(page:number)=>Promise<string>, pageCount:number,
   *   onSentence:(page:number, sentence:object|null)=>void, onState:()=>void,
   *   voice:()=>SpeechSynthesisVoice|undefined, rate:()=>number}} host
   */
  constructor(host) {
    this.host = host;
    this.state = 'stopped';
    this.page = 1;
    this.index = 0;
    this.queue = [];
    this.token = 0;
  }

  async load(page) {
    this.page = page;
    this.queue = sentences(await this.host.getText(page));
  }

  async start(page) {
    const token = ++this.token;
    synth.cancel();
    await this.load(page);
    // Skip pages with no text (covers, scans).
    while (!this.queue.length && this.page < this.host.pageCount && token === this.token) await this.load(this.page + 1);
    if (token !== this.token) return false;
    if (!this.queue.length) {
      this.stop();
      return false;
    }
    this.index = 0;
    this.speak();
    return true;
  }

  speak() {
    const token = ++this.token;
    synth.cancel();
    const sentence = this.queue[this.index];
    const utterance = new SpeechSynthesisUtterance(sentence.text);
    const voice = this.host.voice();
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    utterance.rate = this.host.rate();
    utterance.onend = () => { if (token === this.token) this.next(); };
    utterance.onerror = (e) => {
      if (token === this.token && e.error !== 'interrupted' && e.error !== 'canceled') this.stop();
    };
    this.utterance = utterance; // keep a reference, or Chrome may drop onend
    this.state = 'playing';
    synth.speak(utterance);
    this.host.onSentence(this.page, sentence);
    this.host.onState();
  }

  next() {
    if (this.index + 1 < this.queue.length) {
      this.index++;
      this.speak();
    } else if (this.page < this.host.pageCount) {
      this.start(this.page + 1);
    } else {
      this.stop();
    }
  }

  previous() {
    if (this.index > 0) {
      this.index--;
      this.speak();
    } else if (this.page > 1) {
      this.start(this.page - 1);
    }
  }

  // synth.pause() is unreliable across browsers, so pause stops the sentence
  // and resume reads it again from its start.
  toggle() {
    if (this.state === 'playing') {
      this.token++;
      synth.cancel();
      this.state = 'paused';
      this.host.onState();
    } else if (this.state === 'paused') {
      this.speak();
    }
  }

  restartSentence() {
    if (this.state === 'playing') this.speak();
  }

  stop() {
    this.token++;
    synth.cancel();
    this.state = 'stopped';
    this.host.onSentence(this.page, null);
    this.host.onState();
  }
}
