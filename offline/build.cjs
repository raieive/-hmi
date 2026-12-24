/* eslint @typescript-eslint/no-require-imports: "off" */
// 產生雙擊可離線開啟的模擬頁。若殘留配對或連線程式，停止輸出。
const {build}=require('esbuild');
const fs=require('node:fs'), path=require('node:path');
const source=path.resolve(__dirname,'..');
const read=name=>fs.readFileSync(path.resolve(source,name),'utf8').replaceAll('\r','');
(async()=>{
 const result=await build({
  stdin:{contents:'import {createRoot} from "react-dom/client"; import App from "./app/page"; createRoot(document.getElementById("app")).render(<App/>);',resolveDir:source,loader:'tsx'},
  plugins:[{name:'offline',setup(ctx){
   ctx.onLoad({filter:/zigzag-console\.tsx$/},args=>{
    const contents=read(args.path)
      .replace(/  const \{ connect \} = ble;[^]*?  function place\(/,'  function closeLink() { ble.disconnect(); }\n  function place(')
      .replace('const [loaded, setLoaded] = useState(false);','const loaded = true;')
      .replace(/        <nav className="pico-links"[^]*?<\/nav>/,'')
      .replace(/      <h2 id="zz-connect-title"[^]*?(?=      <div className="zz-row zz-demo-row">)/,
        '<h2 id="zz-connect-title">黑板清洗模擬</h2><p>進入模擬後，勾選「模擬安全確認」，依序按「準備」、「鎖定起點」、「開始清洗」。可在模擬控制區選擇起點與速度。</p>\n')
      .replace('"實機控制台"', '"Z 字清洗控制台｜離線展示"')
      .replace('虛擬黑板跑完整流程，可先看介面與 Z 字路徑。','虛擬黑板觀察清洗路徑，不會連接實機。')
      .replace(/\{link\.ros \? <div><dt>橋接<\/dt>.*?<\/div>\}/, '')
      .replace('{link.ros ? "ROS 2 連線" : link.demo ? "模擬連線" : "藍牙連線"}', '模擬連線');
    return {contents,loader:'tsx'};
   });
   ctx.onLoad({filter:/settings-store\.ts$/},args=>({contents:read(args.path).replace('const storageKey =', 'const localStorage = new Map<string,string>();\nconst storageKey =').replaceAll('localStorage.getItem','localStorage.get').replaceAll('localStorage.setItem','localStorage.set'),loader:'ts'}));
  }}],
  bundle:true,write:false,minify:true,jsx:'automatic',legalComments:'inline',define:{'process.env.NODE_ENV':'"production"'}
 });
 const script=result.outputFiles[0].text.replaceAll('</script','<\\/script');
 if(/requestDevice|openSession|bluetooth\.getDevices|ble-auto-key|blackboard-zigzag-pairing|localhost:9090|\/cleaner\/command|new WebSocket/.test(script))throw Error('Hardware transport present');
 const html='<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>水洗黑板清潔機器人｜離線展示</title><style>'+read('app/globals.css')+'</style></head><body><div id="app"></div><script>'+script+'</script></body></html>';
 fs.writeFileSync(path.join(__dirname,'index.html'),html);
 console.log('Built offline demo',html.length);
})().catch(e=>{console.error(e);process.exitCode=1});
