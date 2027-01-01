"""Measures how fast this computer trains the two nets, on random pictures.
usage: python speed.py [cuda|cpu]"""
import sys
import time

import torch
import torch.nn.functional as F

import color
import eraser


def measure(name, batch, step, device):
    done, start = 0, None
    begin = time.time()
    while time.time() - begin < 120 and done < 25:
        step()
        if device == "cuda":
            torch.cuda.synchronize()
        done += 1
        if done == 5:  # the first steps prepare kernels and memory
            start = time.time()
    if done > 5:
        rate = (done - 5) / (time.time() - start)
        print(f"{name}: {rate:.2f} steps/s, {rate * batch:.1f} pictures/s", flush=True)
    else:
        print(f"{name}: only {done} steps in {time.time() - begin:.0f} s", flush=True)


def main():
    device = sys.argv[1] if len(sys.argv) > 1 else ("cuda" if torch.cuda.is_available() else "cpu")
    name = torch.cuda.get_device_name() if device == "cuda" else f"cpu, {torch.get_num_threads()} threads"
    print(torch.__version__, name, flush=True)
    a = torch.rand(1, 1, 32, 32, device=device)  # does the wave transform work here, and correctly?
    print("wave transform error", (torch.fft.irfft2(torch.fft.rfft2(a), s=(32, 32)) - a).abs().max().item())
    for batch in (4, 8):
        net, judge = eraser.Net().to(device), eraser.Judge().to(device)
        optimizer = torch.optim.AdamW(net.parameters(), 1e-4)
        x = torch.rand(batch, 3, 256, 256, device=device)
        m = torch.zeros(batch, 1, 256, 256, device=device)
        m[..., 80:160, 80:160] = 1

        def step():
            with torch.autocast(device, torch.bfloat16):
                judge(x)
                y = net(x, m)
                score, _ = judge(y)
                loss = (y - x).abs().mean() + F.softplus(-score.float()).mean()
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
            if not torch.isfinite(loss):
                raise RuntimeError("the loss is not a number")

        try:
            measure(f"eraser, batch {batch}", batch, step, device)
        except RuntimeError as error:
            print(f"eraser, batch {batch}: {str(error)[:300]}", flush=True)
    net = color.Net(213, 601).to(device).to(memory_format=torch.channels_last)
    optimizer = torch.optim.AdamW(net.parameters(), 1e-4)
    x = torch.rand(32, 1, 192, 192, device=device).contiguous(memory_format=torch.channels_last)

    def paint():
        with torch.autocast(device, torch.bfloat16):
            y, names = net(x)
        loss = y.float().square().mean() + names.float().square().mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()

    try:
        measure("colouring, batch 32", 32, paint, device)
    except RuntimeError as error:
        print(f"colouring: {str(error)[:300]}", flush=True)


if __name__ == "__main__":
    main()
