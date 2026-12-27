"""Download a larger labelled set from Open Images for tests/evaluate_detection.py --photos.

The photos stay outside the repository. Labels come from the dataset, where some objects are
not marked, so compare two versions of the app on it instead of reading one result alone.
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
import json
from pathlib import Path
import random
from urllib.request import urlopen, urlretrieve

SOURCE = "https://storage.googleapis.com/openimages"
IMAGES = "https://open-images-dataset.s3.amazonaws.com"
PERSON = {"Person", "Man", "Woman", "Girl", "Boy"}
GROUPS = {
    "person": PERSON,
    "food": {"Food", "Pizza", "Cake", "Dessert", "Sushi", "Hamburger", "Salad", "Seafood", "Sandwich", "Pasta",
             "Pancake", "Hot dog", "Doughnut", "Fast food", "Taco", "Bread", "Cookie", "Croissant", "Waffle",
             "Ice cream", "Fruit", "Apple", "Banana", "Orange", "Muffin", "Burrito", "Baked goods", "Snack",
             "Vegetable", "French fries", "Tart", "Pastry", "Broccoli", "Carrot"},
    "dish": {"Bowl", "Plate", "Tableware"},
    "phone": {"Mobile phone"},
    "drink": {"Coffee cup", "Wine glass", "Coffee", "Beer", "Cocktail", "Juice", "Mug", "Tea", "Wine", "Drink", "Bottle"},
    "plush": {"Teddy bear"},
    "animal": {"Cat", "Dog", "Bird", "Horse", "Rabbit"},
    "plant": {"Flower", "Rose", "Sunflower", "Lily", "Houseplant"},
    "vehicle": {"Car", "Bicycle", "Motorcycle", "Train", "Bus", "Boat", "Taxi"},
    "goods": {"Watch", "Book", "Laptop", "Clock", "Handbag", "Sunglasses", "Glasses", "Camera", "Headphones",
               "High heels", "Necklace", "Backpack", "Vase", "Sculpture"},
}
SCENE = {"Tree", "Building", "House", "Skyscraper", "Tower", "Castle", "Lighthouse", "Window", "Plant",
         "Street light", "Office building", "Bench", "Fountain"}
# Names that make a kind plausible even when the object itself is not marked.
ALSO_PRESENT = {
    "person": PERSON | {"Clothing", "Jeans", "Dress", "Suit", "Mannequin"},
    "food": GROUPS["food"] | {"Drink", "Coffee"},
    "phone": {"Mobile phone", "Telephone", "Ipod", "Tablet computer", "Corded phone"},
    "dish": GROUPS["dish"] | {"Saucer", "Kitchenware", "Mixing bowl", "Platter"},
    "drink": GROUPS["drink"] | {"Drinkware", "Tableware"},
    "plush": GROUPS["plush"] | {"Toy", "Doll"},
    "animal": GROUPS["animal"] | {"Animal", "Sheep", "Cattle", "Goat", "Bull", "Elephant", "Bear", "Brown bear",
                                  "Polar bear", "Zebra", "Giraffe", "Deer", "Fox", "Monkey", "Lion", "Tiger",
                                  "Squirrel", "Duck", "Goose", "Chicken", "Swan", "Owl", "Parrot", "Eagle",
                                  "Penguin", "Sparrow"},
    "plant": GROUPS["plant"] | {"Plant", "Flowerpot"},
    "vehicle": GROUPS["vehicle"] | {"Vehicle", "Land vehicle", "Truck", "Van", "Airplane", "Canoe"},
    "goods": GROUPS["goods"] | {"Wall clock", "Alarm clock", "Suitcase", "Umbrella", "Luggage and bags"},
}


def overlap(first, second):
    width = min(first[2], second[2]) - max(first[0], second[0])
    height = min(first[3], second[3]) - max(first[1], second[1])
    shared = max(0, width) * max(0, height)
    area = lambda box: (box[2] - box[0]) * (box[3] - box[1])
    return shared / (area(first) + area(second) - shared)


def rows(path):
    with urlopen(f"{SOURCE}/{path}") as response:
        yield from csv.reader(line.decode("utf-8") for line in response)


def read_boxes(split):
    names = dict(rows("v5/class-descriptions-boxable.csv"))
    boxes = defaultdict(list)
    table = rows(f"v5/{split}-annotations-bbox.csv")
    column = {name: index for index, name in enumerate(next(table))}
    for row in table:
        left, right, top, bottom = (float(row[column[name]]) for name in ("XMin", "XMax", "YMin", "YMax"))
        boxes[row[column["ImageID"]]].append({
            "name": names[row[column["LabelName"]]], "box": [left, top, right, bottom],
            "area": (right - left) * (bottom - top),
            "group": row[column["IsGroupOf"]] == "1", "drawing": row[column["IsDepiction"]] == "1",
        })
    return boxes


def present_kinds(names):
    kinds = {kind for kind, accepted in ALSO_PRESENT.items() if names & accepted}
    return sorted(kinds | ({"person"} if any(name.startswith("Human ") for name in names) else set()))


def choose(boxes, rotated, per_group):
    """Give each photo one group, with its largest matching object as the main subject."""
    chosen = defaultdict(list)
    for image in random.Random(1).sample(sorted(boxes), len(boxes)):
        marked = boxes[image]
        names = {item["name"] for item in marked}
        if image in rotated or any(item["drawing"] for item in marked):
            continue
        for group, accepted in {**GROUPS, "scene": SCENE}.items():
            if len(chosen[group]) >= per_group:
                continue
            main = max((item for item in marked if item["name"] in accepted), key=lambda item: item["area"], default=None)
            if group == "scene":
                if not names <= SCENE:
                    continue
                main = None
            elif not main or main["group"] or not 0.06 < main["area"] < 0.8:
                continue
            chosen[group].append({
                "file": f"{image}.jpg", "group": group, "set": "check", "main": group if main else None,
                "box": main and main["box"], "present": present_kinds(names),
            })
            break
    chosen["people"] = choose_people(boxes, rotated, per_group, {label["file"] for labels in chosen.values() for label in labels})
    return [label for labels in chosen.values() for label in labels]


def choose_people(boxes, rotated, count, used):
    """Photos of several people of about the same size, with one box around all of them."""
    labels = []
    for image in random.Random(2).sample(sorted(boxes), len(boxes)):
        marked = boxes[image]
        people = [item for item in marked if item["name"] in PERSON]
        if len(labels) == count:
            break
        if f"{image}.jpg" in used or image in rotated or any(item["drawing"] for item in marked) \
                or any(item["group"] for item in people):
            continue
        height = lambda item: item["box"][3] - item["box"][1]
        tallest = max(map(height, people), default=0)
        group = [item["box"] for item in people if height(item) >= tallest * 0.6]
        # One person is often marked twice, for example as a woman and as a girl.
        if tallest < 0.25 or all(overlap(group[0], box) > 0.8 for box in group):
            continue
        around = [min(box[0] for box in group), min(box[1] for box in group),
                  max(box[2] for box in group), max(box[3] for box in group)]
        labels.append({
            "file": f"{image}.jpg", "group": "people", "set": "check", "main": "person",
            "box": around, "present": present_kinds({item["name"] for item in marked}),
        })
    return labels


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="where to put the photos, outside the repository")
    parser.add_argument("--split", choices=("validation", "test"), default="test")
    parser.add_argument("--per-group", type=int, default=100)
    args = parser.parse_args()
    args.folder.mkdir(parents=True, exist_ok=True)
    table = rows(f"2018_04/{args.split}/{args.split}-images-with-rotation.csv")
    column = {name: index for index, name in enumerate(next(table))}
    rotated = {row[column["ImageID"]] for row in table if row[column["Rotation"]] not in ("", "0", "0.0")}
    labels = choose(read_boxes(args.split), rotated, args.per_group)
    with ThreadPoolExecutor(12) as pool:
        list(pool.map(lambda label: urlretrieve(f"{IMAGES}/{args.split}/{label['file']}", args.folder / label["file"]), labels))
    (args.folder / "labels.json").write_text(json.dumps(labels, indent=1))
    print(f"{len(labels)} photos in {args.folder}")


if __name__ == "__main__":
    main()
