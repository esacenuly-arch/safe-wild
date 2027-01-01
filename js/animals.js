// НАЗВАНИЯ. Вторая нейросеть (MobileCLIP) сравнивает картинку со словами и говорит, какое слово подходит лучше.
// Здесь список этих слов: [по-английски, по-русски]. Без русского названия идут НЕ животные: растения, камни, руки.
// Они нужны, чтобы сеть могла ответить: «это вообще не зверь».
//
// Добавили слово? Откройте names.html и замените файл assets/names.bin, иначе сеть нового слова не поймёт.
export const WORDS = [
  ['a tiger', 'Тигр'], ['a white tiger', 'Тигр'], ['a white tiger walking with its head down', 'Тигр'], ['a white bengal tiger with pale stripes', 'Тигр'], ['a lion', 'Лев'], ['a lioness', 'Лев'], ['a white lion', 'Лев'], ['a lion with a big mane lying on the grass', 'Лев'], ['a lioness lying in the shade', 'Лев'],
  ['a leopard', 'Леопард'], ['a snow leopard', 'Снежный барс'], ['a jaguar', 'Ягуар'], ['a cheetah', 'Гепард'], ['a lynx', 'Рысь'], ['a cougar', 'Пума'],
  ['a cat', 'Кошка'], ['a dog', 'Собака'], ['a wolf', 'Волк'], ['a fox', 'Лиса'], ['a hyena', 'Гиена'],
  ['a raccoon', 'Енот'], ['a red panda', 'Красная панда'], ['a giant panda', 'Панда'], ['a brown bear', 'Медведь'], ['a black bear', 'Медведь'], ['a polar bear', 'Белый медведь'],
  ['a badger', 'Барсук'], ['a skunk', 'Скунс'], ['an otter', 'Выдра'], ['a beaver', 'Бобёр'], ['a squirrel', 'Белка'], ['a rabbit', 'Кролик'],
  ['a hedgehog', 'Ёж'], ['a porcupine', 'Дикобраз'], ['a meerkat', 'Сурикат'], ['a monkey', 'Обезьяна'], ['a gorilla', 'Горилла'], ['a chimpanzee', 'Шимпанзе'],
  ['an orangutan', 'Орангутан'], ['a lemur', 'Лемур'], ['an elephant', 'Слон'], ['a giraffe', 'Жираф'], ['a zebra', 'Зебра'], ['a horse', 'Лошадь'], ['a donkey', 'Осёл'],
  ['a cow', 'Корова'], ['a buffalo', 'Буйвол'], ['a bison', 'Бизон'], ['a sheep', 'Овца'], ['a goat', 'Козёл'], ['a deer', 'Олень'], ['an antelope', 'Антилопа'],
  ['a camel', 'Верблюд'], ['a llama', 'Лама'], ['a pig', 'Свинья'], ['a wild boar', 'Кабан'], ['a hippopotamus', 'Бегемот'], ['a rhinoceros', 'Носорог'], ['a rhinoceros lying on the ground', 'Носорог'], ['the back of a grey rhinoceros', 'Носорог'],
  ['a kangaroo', 'Кенгуру'], ['a koala', 'Коала'], ['a sloth', 'Ленивец'], ['a seal', 'Тюлень'], ['a penguin', 'Пингвин'], ['an ostrich', 'Страус'],
  ['a peacock', 'Павлин'], ['a parrot', 'Попугай'], ['a flamingo', 'Фламинго'], ['an owl', 'Сова'], ['an eagle', 'Орёл'], ['a duck', 'Утка'], ['a swan', 'Лебедь'],
  ['a chicken', 'Курица'], ['a bird', 'Птица'], ['a crocodile', 'Крокодил'], ['a turtle', 'Черепаха'], ['a snake', 'Змея'], ['a lizard', 'Ящерица'],
  ['a frog', 'Лягушка'], ['a fish', 'Рыба'], ['a teddy bear toy', 'Мишка'], ['a plush toy animal', 'Животное'],
  ['a person'], ['a human hand'], ['a green plant'], ['a bush'], ['a tree trunk'], ['grass'], ['a rock'], ['a metal fence'],
  ['a cage'], ['a building'], ['the ground'], ['text on screen'], ['a chair'], ['clothes'],
];
export const PLANTS = ['a green plant', 'a bush', 'a tree trunk', 'grass'];

// Этих животных умеет искать первая нейросеть. Она хорошо видит, ГДЕ зверь, но тигра называет зеброй,
// поэтому название всегда спрашиваем у второй.
export const BEASTS = new Set(['teddy bear', 'bear', 'dog', 'cat', 'bird', 'horse', 'sheep', 'cow', 'elephant', 'zebra', 'giraffe']);
