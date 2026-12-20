"""Sample an ordinary HTML5 player using a fresh, sandboxed browser profile.

No credentials, external profiles, player APIs, manifests or stream resolvers.
Protected or inaccessible video cannot be inspected. Never store media in a report.
"""

from __future__ import annotations

import base64
from functools import lru_cache
from urllib.parse import urlsplit

from .provider import Stopped
from .sources import public_address


def sample_player(url, folder, cancel):
    from playwright.sync_api import Error as PlayerError
    from playwright.sync_api import sync_playwright

    frames, audio = [], []

    @lru_cache(maxsize=128)
    def allowed(host):
        if not host:
            return False
        try:
            public_address("https://" + host + "/")
        except (ValueError, OSError):
            return False
        return True

    def guard(route):
        p = urlsplit(route.request.url)
        try:
            ok = p.scheme == "https" and p.port in (443, None) and not p.username and allowed(p.hostname)
        except ValueError:
            ok = False
        if ok:
            route.continue_()
        else:
            route.abort()

    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge", headless=True, chromium_sandbox=True)
        try:
            context = browser.new_context(accept_downloads=False, service_workers="block")
            context.route("**/*", guard)
            context.route_web_socket("**/*", lambda ws: ws.close())
            page = context.new_page()
            page.set_default_timeout(10500)
            page.add_init_script("""document.addEventListener("play", e => {
                if(e.target instanceof HTMLMediaElement)e.target.muted=true
            }, true)""")
            page.goto(url, wait_until="domcontentloaded", timeout=15000)
            page.wait_for_function("""() => {
              const v=document.querySelector('video')
              return v && !v.mediaKeys && v.readyState>=2 && Number.isFinite(v.duration) && v.duration>2
            }""")
            vid = page.locator("video").first
            duration = vid.evaluate("v=>v.duration")
            windows = min(3, max(1, int(duration // 14)))
            for index in range(windows):
                if cancel.is_set():
                    raise Stopped()
                start = max(0, int(duration * (index + 0.45) / windows) - 4)
                try:
                    vid.evaluate(
                        """(v,sec)=>{v.muted=true;v.currentTime=sec;v.play().catch(()=>{})}""", start
                    )
                    page.wait_for_function(
                        """sec=>{
                      const v=document.querySelector("video")
                      return !!v && !v.mediaKeys && !v.seeking && v.readyState>=2 && Math.abs(v.currentTime-sec)<3
                    }""",
                        arg=start,
                    )
                    # Canvas and captureStream enforce the player's origin and copy protections.
                    data = vid.evaluate("""async v=>{
                      if (v.mediaKeys || !v.videoWidth || !v.videoHeight) return null
                      const canvas=document.createElement('canvas')
                      canvas.width=Math.min(800,v.videoWidth)
                      canvas.height=Math.min(1000,Math.round(canvas.width*v.videoHeight/v.videoWidth))
                      function frame(){
                        if(v.mediaKeys)return null
                        const ctx=canvas.getContext('2d')
                        ctx.drawImage(v,0,0,canvas.width,canvas.height)
                        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data
                        let low=255,high=0
                        for(let i=0;i<pixels.length;i+=512){low=Math.min(low,pixels[i]);high=Math.max(high,pixels[i])}
                        if(high-low<12)return null
                        return [Math.floor(v.currentTime),canvas.toDataURL('image/jpeg',0.83).split(',')[1]]
                      }
                      const result={start:Math.floor(v.currentTime),frames:[frame()]}
                      if(v.paused || !v.captureStream)return result
                      try {
                        const tracks=v.captureStream().getAudioTracks()
                        if(!tracks.length)return result
                        const recorder=new MediaRecorder(new MediaStream(tracks),{mimeType:"audio/webm;codecs=opus"})
                        const chunks=[]
                        recorder.ondataavailable=e=>chunks.push(e.data)
                        const stopped=new Promise(done=>recorder.onstop=done)
                        recorder.start()
                        await new Promise(done=>setTimeout(done, Math.min(9000, (v.duration-v.currentTime)*1000)))
                        if(recorder.state!=='inactive')recorder.stop()
                        await Promise.race([stopped,new Promise(done=>setTimeout(done,1000))])
                        tracks.forEach(t=>t.stop())
                        if(v.currentTime>result.start+1 && !v.mediaKeys){
                          const bytes=new Uint8Array(await new Blob(chunks).arrayBuffer())
                          if(bytes.length<350000)result.audio=btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(''))
                          result.frames.push(frame())
                        }
                      } catch {}
                      return result
                    }""")
                    if not data:
                        continue
                    for pair in data["frames"]:
                        if pair:
                            sec, payload = pair
                            path = folder / f"view-{sec}.jpg"
                            path.write_bytes(base64.b64decode(payload, validate=True))
                            frames.append((sec, path))
                    if data.get("audio"):
                        file = folder / f"sound-{index}.webm"
                        file.write_bytes(base64.b64decode(data["audio"], validate=True))
                        audio.append((data["start"], file))
                except Stopped:
                    raise
                except (PlayerError, OSError, ValueError, TypeError) as exc:
                    if not frames and index == windows - 1:
                        raise RuntimeError("播放器未提供可用的公开片段") from exc
        finally:
            browser.close()
    return frames, audio
