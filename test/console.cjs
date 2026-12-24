// 只操作模擬模式，實體藍牙 API 一律停用。
// 本檔使用 Node CommonJS，以 NODE_PATH 載入測試機上的 Playwright。
/* eslint @typescript-eslint/no-require-imports: "off" */
const assert = require("node:assert/strict");
const consoleUrl = process.env.CLEANER_TEST_URL || "http://127.0.0.1:39122/";
const {chromium} = require("playwright");
const path = require("node:path");
function fakePico() {
  const st = new DataView(new ArrayBuffer(21));
  st.setUint8(0,4);
  st.setUint8(1,164);
  const cal = new DataView(new ArrayBuffer(33));
  cal.setUint8(0,2); cal.setUint8(1,4); cal.setUint16(22,15380,true);
  cal.setUint8(25,2); cal.setUint8(26,100);
  cal.setUint16(28,1000,true); cal.setUint16(30,1000,true);
  const device = new EventTarget();
  window.mock = { commands:[], requests:0, power:true, st, cal, device, wrong:false };
  const m=window.mock;
  device.id="mock-pico";
  device.gatt={
    connected:false,
    async connect(){
      if (!m.power) throw new Error("off");
      this.connected=true;
      return this;
    },
    disconnect(){
      if (!this.connected) return;
      this.connected=false;
      device.dispatchEvent(new Event("gattserverdisconnected"));
    },
    async getPrimaryService(){
      return { async getCharacteristic(uuid) {
        return {
          async readValue(){
            if(!device.gatt.connected) throw new Error("off");
            return uuid.endsWith("05")?new DataView(new ArrayBuffer(16)):uuid.endsWith("07")?st:cal;
          },
          async writeValueWithResponse(frame){
            if(m.wrong) throw new Error("key");
            const op=frame[0];
            m.commands.push(op);
            if(op===5) return;
            st.setUint8(4, st.getUint8(4)+1);
            st.setUint8(5,1);
            if(op===1){
              st.setUint8(1,165);
              st.setUint8(19,15);
              [586,315,115,872].forEach((v,i)=>st.setUint16(11+i*2,v,true));
              st.setUint16(7,586,true);
            }
            if(op===2) st.setUint8(1,181);
            if(op===9){ st.setUint8(1,163); st.setUint8(6,9); st.setUint8(3,frame[1]); }
            if(op===6 || op===7){ st.setUint8(1,op===7?172:164); st.setUint8(6,0); st.setUint8(19,0); }
          },
        };
      }};
    },
  };
  Object.defineProperty(navigator,"bluetooth",{value:{
    requestDevice:async()=>{m.requests++; return device;},
    getDevices:sessionStorage.noRestore ? undefined : async()=>[{id:"other-pico"},device],
  }});
}


(async()=>{
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
  });
  try {
    const page = await browser.newPage({viewport:{width:1400,height:990}});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(()=>Object.defineProperty(navigator,"bluetooth",{value:undefined}));
    await page.goto(consoleUrl,{timeout:18000});
    const button=name=>page.getByRole("button",{name,exact:true});
    const click=async name=>button(name).click({timeout:8000});
    const screenshot=async name=>page.screenshot({path:path.join(__dirname,name+".png")});
    const waitPhase=async phase=>page.locator(".zz-phase-label").filter({hasText:phase}).waitFor({timeout:10000});
    await page.waitForFunction(()=>document.querySelector(".zz-demo-row button:enabled"));
    await screenshot("connect");
    await click("模擬模式（不接 Pico）");
    await waitPhase("待命");
    await page.locator(".zz-demo select").selectOption("10");
    const sure=page.locator("#zz-mission-title + ol + label input");
    for(const start of ["板面中央","車頭貼邊","角落出發"]){
      await click(start);
      await sure.check();
      await click("準備");
      await click("鎖定起點");
      await click("開始清洗");
      await waitPhase(start==="板面中央"?"直行清洗":"掉頭");
      if(start==="板面中央"){
        await page.waitForTimeout(4500);
        assert.ok(await page.locator(".zz-covered").count()>0);
        assert.ok(await page.locator(".zz-path").count()>0);
        const paths=await page.locator(".zz-path").evaluateAll(nodes=>nodes.map(p=>p.getAttribute("d")));
        for (const points of paths) {
          const pts=[...points.matchAll(/[ML](-?\d+) (-?\d+)/g)];
          for(let i=1;i<pts.length;i++) {
            assert.ok(Math.hypot(pts[i][1]-pts[i-1][1],pts[i][2]-pts[i-1][2])<65, "路徑不應跨越板面跳動");
          }
        }
        await page.evaluate(()=>window.scrollTo(0,0));
        await screenshot("route");
        for(const width of [390,768,1024,1400]){
          await page.setViewportSize({width,height:990});
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
          if(width===390) await screenshot("mobile");
        }
        await click("模擬藍牙斷線");
        await waitPhase("任務中止");
        assert.equal(await sure.isChecked(),false);
        assert.equal(await button("開始清洗").isDisabled(),true);
      }else{
        await click(start==="車頭貼邊"?"停止清洗":"緊急停止");
        await waitPhase(start==="車頭貼邊"?"待命":"急停鎖定");
      }
      console.log(start,"PASS");
    }
    await click("解除急停");
    await click("板面中央");
    await sure.check(); await click("準備"); await click("鎖定起點"); await click("開始清洗");
    await page.locator(".zz-phase-label").filter({hasText:"清洗完成"}).waitFor({timeout:75000});
    await page.locator(".zz-stat-sub").filter({hasText:"第 2 趟"}).waitFor();
    await page.evaluate(()=>window.scrollTo(0,0));
    await screenshot("complete");
    console.log("PASS: full second sweep");
    // 另一個隔離頁面只提供假的 GATT，驗證裝置授權、斷電重連與停止。
    const mockPage=await browser.newPage();
    mockPage.setDefaultTimeout(10000);
    mockPage.on("pageerror",e=>errors.push(e.message));
    await mockPage.addInitScript(fakePico);
    await mockPage.goto(consoleUrl);
    const action=name=>mockPage.getByRole("button",{name,exact:true}).click();
    await mockPage.waitForFunction(()=>!document.querySelector(".zz-connect button")?.disabled);
    await mockPage.locator('input[type="file"]').setInputFiles({
      name:"mock.bin",mimeType:"application/octet-stream",buffer:Buffer.alloc(32),
    });
    await action("連線到 Pico");
    await mockPage.locator(".zz-link-pill.connected").waitFor();
    assert.deepEqual(await mockPage.evaluate(()=>window.mock.commands),[5]);
    await action("只測距");
    await mockPage.locator(".zz-range b").filter({hasText:"586 mm"}).waitFor();
    assert.deepEqual(await mockPage.evaluate(()=>window.mock.commands),[5,1]);
    assert.ok(await mockPage.getByRole("button",{name:"開始清洗",exact:true}).isDisabled());
    await mockPage.locator("#zz-mission-title + ol + label input").check();
    await action("準備"); await action("鎖定起點"); await action("開始清洗");
    await mockPage.locator(".zz-phase-label").filter({hasText:"換行前進"}).waitFor();
    await action("停止清洗");
    await mockPage.waitForFunction(()=>window.mock.commands.includes(6));
    await mockPage.evaluate(()=>{window.mock.power=false;window.mock.device.gatt.disconnect();});
    await mockPage.waitForTimeout(1400);
    await mockPage.evaluate(()=>window.mock.power=true);
    await mockPage.locator(".zz-link-pill.connected").waitFor();
    const ops=await mockPage.evaluate(()=>window.mock.commands);
    assert.deepEqual(ops.slice(ops.indexOf(6)+1),[5]);
    assert.equal(await mockPage.locator("#zz-mission-title + ol + label input").isChecked(),false);
    await mockPage.reload();
    await mockPage.locator(".zz-link-pill.connected").waitFor();
    assert.deepEqual(await mockPage.evaluate(()=>window.mock.commands),[5]);
    assert.equal(await mockPage.evaluate(()=>window.mock.requests),0);
    await action("中斷連線"); await mockPage.waitForTimeout(150);
    await mockPage.reload();
    await mockPage.getByText(/自動連線已暫停/).waitFor();
    assert.deepEqual(await mockPage.evaluate(()=>window.mock.commands),[]);
    await action("忘記配對");
    console.log("PASS: mock connection, power cycle, reload, pause and forget");
    // 模擬一台非 fake-pico 的 ROS 裝置。攔截本機 WebSocket，不操作實體閘道。
    const ros = await browser.newPage();
    await ros.addInitScript(()=>Object.defineProperty(navigator,"bluetooth",{value:undefined}));
    const actions=[];
    await ros.routeWebSocket("ws://localhost:9090/", socket=>{
      const pub=(topic,msg)=>socket.send(JSON.stringify({op:"publish",topic:"/cleaner/"+topic,msg}));
      const data=Buffer.alloc(21); data[0]=4; data[1]=132; data[19]=15;
      const cal=Buffer.alloc(33); cal[0]=2; cal[25]=2;
      socket.onMessage(raw=>{
        const m=JSON.parse(raw);
        if(m.op==="subscribe" && m.topic==="/cleaner/calibration_raw"){
          pub("status",{link_state:"connected",device:"Pico W",operator_present:false});
          pub("status_raw",{data:data.toString("base64")});
          pub("calibration_raw",{data:cal.toString("base64")});
        }else if(m.op==="call_service"){
          actions.push(m.args.action);
          data[1]=133; data[4]++; data[5]=1; data.writeUInt16LE(321,11);
          pub("status_raw",{data:data.toString("base64")});
          socket.send(JSON.stringify({op:"service_response",id:m.id,service:m.service,result:true,values:{accepted:true}}));
        }else if(m.op==="publish") actions.push("heartbeat");
      });
    });
    await ros.goto(consoleUrl);
    const control=name=>ros.getByRole("button",{name,exact:true});
    await control("透過 ROS 2 連線（ws://localhost:9090）").click();
    await ros.getByText(/GP14 急停尚未修復/).waitFor();
    for(const name of ["準備","鎖定起點","開始清洗","寫入 Pico"]) assert.ok(await control(name).isDisabled(),name);
    await control("只測距").click();
    await ros.getByText("321 mm",{exact:true}).first().waitFor();
    await control("停止清洗").click();
    await ros.getByText("停止清洗：Pico 已接受。",{exact:true}).waitFor();
    assert.deepEqual(actions,["prepare","stop"]);
    console.log("PASS: ROS ranging-only UI, no operator heartbeat");
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
})().catch(e=>{console.error(e); process.exitCode=1;});
