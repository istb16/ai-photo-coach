"""The net behind shadows.py: a small U-Net that looks at the whole picture by attention, where it is 8 times smaller."""
import torch
from torch import nn
from torch.nn import functional as F


def start_at_zero(*layers):
    for layer in layers:
        nn.init.zeros_(layer.weight)
        nn.init.zeros_(layer.bias)


class Norm(nn.Module):
    """Evens out the channels at each place."""

    def __init__(self, channels):
        super().__init__()
        self.g = nn.Parameter(torch.ones(channels))
        self.b = nn.Parameter(torch.zeros(channels))

    def forward(self, x):
        rest = x - x.mean(1, keepdim=True)
        return rest / (rest.pow(2).mean(1, keepdim=True) + 1e-5).sqrt() * self.g[:, None, None] + self.b[:, None, None]


class Near(nn.Module):
    """Looks at what is next to each place."""

    def __init__(self, channels):
        super().__init__()
        self.n = Norm(channels)
        self.a = nn.Conv2d(channels, channels, 3, padding=1)
        self.b = nn.Conv2d(channels, channels, 3, padding=1)
        start_at_zero(self.b)

    def forward(self, x):
        return x + self.b(F.gelu(self.a(self.n(x))))


class Everywhere(nn.Module):
    """Looks at all places that are alike."""

    def __init__(self, channels, heads):
        super().__init__()
        self.h = heads
        self.p = nn.Conv2d(channels, channels, 3, padding=1, groups=channels)
        self.n = Norm(channels)
        self.q = nn.Conv2d(channels, 3 * channels, 1, bias=False)
        self.o = nn.Conv2d(channels, channels, 1)
        self.t = nn.Parameter(torch.full((heads, 1, 1), 8.0))
        self.m = Norm(channels)
        self.a = nn.Conv2d(channels, 3 * channels, 1)
        self.b = nn.Conv2d(3 * channels, channels, 1)
        start_at_zero(self.p, self.o, self.b)

    def forward(self, x):
        x = x + self.p(x)
        count, channels, height, width = x.shape
        parts = self.q(self.n(x)).view(count, 3, self.h, channels // self.h, height * width).transpose(-1, -2)
        asked, known, values = parts.unbind(1)
        seen = F.scaled_dot_product_attention(F.normalize(asked, dim=-1) * self.t, F.normalize(known, dim=-1), values, scale=1.0)
        x = x + self.o(seen.transpose(-1, -2).reshape(count, channels, height, width))
        return x + self.b(F.gelu(self.a(self.m(x))))


class Net(nn.Module):
    """Both sides of the picture are multiples of 8."""

    def __init__(self, before, after, first, middle, depth, heads):
        super().__init__()
        widths = [first, 2 * first, 4 * first, middle]
        pairs = list(zip(widths[:-1], widths[1:]))
        self.i = nn.Conv2d(before, first, 3, padding=1)
        self.e = nn.ModuleList(nn.Sequential(Near(a), nn.Conv2d(a, b, 2, 2)) for a, b in pairs)
        self.m = nn.ModuleList(Everywhere(middle, heads) for _ in range(depth))
        self.u = nn.ModuleList(nn.Conv2d(b, a, 1) for a, b in pairs)
        self.d = nn.ModuleList(nn.Sequential(nn.Conv2d(2 * a, a, 1), Near(a)) for a, _ in pairs)
        self.o = nn.Conv2d(first, after, 3, padding=1)

    def forward(self, x):
        y = self.i(x)
        levels = []
        for near, smaller in self.e:
            levels.append(near(y))
            y = smaller(levels[-1])
        for block in self.m:
            y = block(y)
        for up, join in zip(reversed(self.u), reversed(self.d)):
            y = join(torch.cat((F.interpolate(up(y), scale_factor=2, mode="nearest"), levels.pop()), 1))
        return self.o(y)
