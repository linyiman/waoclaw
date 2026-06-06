import WebSocket from 'ws';
import { ipcMain, WebContents } from 'electron';

export class WSClientManager {
  private ws: WebSocket | null = null;
  private pingInterval: NodeJS.Timeout | null = null;
  private webContents: WebContents;

  constructor(webContents: WebContents) {
    this.webContents = webContents;
    this.setupIpc();
  }

  private setupIpc() {
    ipcMain.handle('ws:connect', (event, { url, accessKey, status = 'idle' }) => {
      return this.connect(url, accessKey, status);
    });

    ipcMain.handle('ws:disconnect', () => {
      this.disconnect();
      return true;
    });

    ipcMain.handle('ws:send', (event, data) => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify(data));
        return true;
      }
      return false;
    });
  }

  private connect(url: string, accessKey: string, status: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.disconnect(); // Disconnect existing

      try {
        this.ws = new WebSocket(url, {
          headers: {
            'AccessKey': accessKey,
            'Status': status,
            'ClientType': 'claw'
          }
        });

        this.ws.on('open', () => {
          this.startPing();
          this.webContents.send('ws:event', { type: 'open' });
          resolve(true);
        });

        this.ws.on('message', (data) => {
          try {
            const parsed = JSON.parse(data.toString());
            this.webContents.send('ws:event', { type: 'message', data: parsed });
          } catch (e) {
            console.error('Failed to parse WS message', e);
          }
        });

        this.ws.on('error', (error) => {
          console.error('WS Error:', error);
          this.webContents.send('ws:event', { type: 'error', error: error.message });
          resolve(false);
        });

        this.ws.on('close', () => {
          this.stopPing();
          this.webContents.send('ws:event', { type: 'close' });
        });
      } catch (e) {
        console.error('WS Connection Error:', e);
        resolve(false);
      }
    });
  }

  private disconnect() {
    this.stopPing();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  private startPing() {
    this.stopPing();
    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Front-end should generate request_id, but here we can just generate a random one or use a timestamp
        this.ws.send(JSON.stringify({
          cmd: 'ping'
        }));
      }
    }, 10000);
  }

  private stopPing() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }
}
