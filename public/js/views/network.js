import { $ } from "../dom.js";
import { num, fmtRate, fmtBytes } from "../format.js";

  export function renderNetwork(net) {
    if (net.available) {
      $("netRx").textContent = num(net.rxBytesPerSec) === null ? "采样中" : fmtRate(net.rxBytesPerSec);
      $("netTx").textContent = num(net.txBytesPerSec) === null ? "采样中" : fmtRate(net.txBytesPerSec);
      $("rxTotal").textContent = fmtBytes(net.rxTotalBytes);
      $("txTotal").textContent = fmtBytes(net.txTotalBytes);
      const iface = net.interface || "WAN";
      $("netIface").textContent = `${iface} · WAN 口`;
      $("netIface").title = net.note || "路由器 WAN 口实时出入流量";
    } else {
      $("netRx").textContent = "--";
      $("netTx").textContent = "--";
      $("rxTotal").textContent = "--";
      $("txTotal").textContent = "--";
      $("netIface").textContent = "WAN 不可用";
      $("netIface").title = net.error || net.note || "WAN 采集器未连接";
    }
  }
